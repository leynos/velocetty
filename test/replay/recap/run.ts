/** @file Replay a bounded recap on a verified Electron build, separating atomicity and delivery. */
import type {Rectangle} from 'electron';
import {filmstripLaunch, parseProbeArguments, runProbe, type Probe} from '../launch';
import {detectRenderer} from '../filmstrip-queries';
import {requiresStrictComparison} from '../filmstrip';
import {classify, type Reference} from './delivery';
import {rates, recap} from './frames';
import fixture from './fixture.json';
import {measurementTools} from './measure';
import {clearScreenAndCheckWrap} from './wrap-restore';
import {captureReferences, capturePass, persistImages} from './capture';
import {collect, openCapture, referenceImage, screenBounds} from './pictures';
import {evidence} from './evidence';
import {verify, verifyReferences} from './verify';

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

function recordReferences({probe, driver, writer}: Session, rect: Rectangle) {
  return captureReferences(frames, {
    resize: (cols) => driver.evaluate(({term}, width) => term.resize(width, term.rows), cols),
    send: (chunk) =>
      driver.evaluate(({term}, data) => new Promise<void>((resolve) => term.write(data, resolve)), chunk),
    save: async () => writer.saveImage(await referenceImage(probe, rect)),
    report: (pictures) => writer.report('references', {pictures})
  });
}

async function captureRate({probe, driver}: Session, rect: Rectangle, rate: number) {
  const tools = await probe.page.evaluateHandle(measurementTools);
  try {
    const session = await openCapture(probe, rect);
    return await capturePass({
      measure: async () => {
        const measured = await tools.evaluate((ops, input) => ops.measure(input), {frames, rate, driver});
        await probe.page.waitForTimeout(200);
        return measured;
      },
      collect: async () => {
        try {
          return await session.evaluate(collect);
        } finally {
          await session.dispose();
        }
      },
      clearScreen: () => driver.evaluate(clearScreenAndCheckWrap)
    });
  } finally {
    await tools.dispose();
  }
}

type Pass = {rect: Rectangle; reference: Reference[]; rate: number; round: number};
async function runRate(session: Session, {rect, reference, rate, round}: Pass) {
  const {probe, writer} = session;
  await seed(session);
  const {measured, images, wrapped} = await captureRate(session, rect, rate);
  const backend = await detectRenderer(probe.page);
  const captured = await persistImages(images, writer.saveImage);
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
    const reference = await recordReferences(session, rect);
    verifyReferences(reference, requiresStrictComparison(probe.revision));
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
