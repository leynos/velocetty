/** @file Replay a bounded recap on a verified Electron build, separating atomicity and delivery. */
import type {Rectangle} from 'electron';
import {filmstripLaunch, parseProbeArguments, runProbe, type Probe} from '../launch';
import {detectRenderer} from '../filmstrip-queries';
import {requiresStrictComparison} from '../filmstrip';
import {checkAtomic, classify, type Reference} from './delivery';
import {rates, recap} from './frames';
import fixture from './fixture.json';
import {measure, probeWrapRestore} from './measure';
import {collect, openCapture, referenceImage, screenBounds} from './pictures';
import {evidence} from './evidence';
import {verify} from './verify';

const frames = recap();

function pageDriver({page}: Probe) {
  return page.evaluateHandle(() => ({
    term: globalThis.__baudProbe.term,
    now: () => performance.now(),
    sleep: (delay: number) => new Promise<void>((resolve) => setTimeout(resolve, delay)),
    settle: () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  }));
}
type Session = {probe: Probe; driver: Awaited<ReturnType<typeof pageDriver>>; writer: ReturnType<typeof evidence>};

async function seed({driver, probe}: Session) {
  await driver.evaluate(
    async ({term}, {columns, rows}) => {
      term.reset();
      term.resize(columns, rows);
      await new Promise<void>((resolve) => term.write('\x1B[?1049h\x1B[?25l', resolve));
    },
    {columns: frames[0].cols, rows: frames[0].lines.length}
  );
  await probe.page.waitForTimeout(150);
}

async function references({probe, driver, writer}: Session, rect: Rectangle) {
  const pictures: Reference[] = [];
  const save = async () => writer.saveImage(await referenceImage(probe, rect));
  const send = (chunk: string) =>
    driver.evaluate(({term}, data) => new Promise<void>((resolve) => term.write(data, resolve)), chunk);
  for (const {index, cols, start, end} of frames) {
    await driver.evaluate(({term}, width) => term.resize(width, term.rows), cols);
    const before = await save();
    await send(start);
    const partial = await save();
    await send(end);
    const after = await save();
    // Paint the same first chunk without synchronization, then restore the completed scene.
    await send(start.replace('\x1B[?2026h', ''));
    const control = await save();
    await send(end.replace('\x1B[?2026l', ''));
    pictures.push({index, before, partial, after, control});
  }
  await writer.report('references', {pictures});
  for (const {before, partial, after, control} of pictures) {
    checkAtomic(before, partial, after, requiresStrictComparison(probe.revision));
    if (control === after || control === before) throw new Error('Indistinguishable split paint control');
  }
  return pictures;
}

async function captureRate({probe, driver}: Session, rect: Rectangle, rate: number) {
  const session = await openCapture(probe, rect);
  let measured;
  let images;
  try {
    measured = await probe.page.evaluate(measure, {frames, rate, driver});
    await probe.page.waitForTimeout(200);
  } finally {
    try {
      images = await session.evaluate(collect);
    } finally {
      await session.dispose();
    }
  }
  return {measured, images};
}

type Pass = {rect: Rectangle; reference: Reference[]; rate: number; round: number};
async function runRate(session: Session, {rect, reference, rate, round}: Pass) {
  const {probe, driver, writer} = session;
  await seed(session);
  const {measured, images} = await captureRate(session, rect, rate);
  // captureRate awaits collect and disposes its handle before the screen is cleared.
  const wrapped = await driver.evaluate(probeWrapRestore);
  const backend = await detectRenderer(probe.page);
  const captured = await Promise.all(
    images.map(async ({time, base64}) => ({time, hash: await writer.saveImage(base64)}))
  );
  const delivered = classify(
    reference,
    captured.map((frame) => frame.hash)
  );
  const result = {measured, delivered, wrapped, backend};
  await writer.report(`${round}-${rate}`, {...measured, captured, delivered, wrapped, backend});
  return result;
}

async function run(probe: Probe) {
  const driver = await pageDriver(probe);
  const session = {probe, driver, writer: evidence(probe)};
  try {
    await seed(session);
    const rect = await screenBounds(probe);
    const reference = await references(session, rect);
    const results = [];
    for (let round = 0; round < probe.rounds; round++) {
      for (const rate of rates) {
        const result = await runRate(session, {rect, reference, rate, round});
        results.push(result);
        const {measured, delivered} = result;
        console.log(
          probe.actual,
          rate,
          measured.submitted.length,
          measured.parsed.length,
          delivered.distinct,
          delivered.partial.length,
          delivered.unresolved.length
        );
      }
    }
    for (const result of results) verify(probe, result, fixture);
  } finally {
    await driver.dispose();
  }
}

await runProbe(parseProbeArguments(process.argv.slice(2)), run, filmstripLaunch);
