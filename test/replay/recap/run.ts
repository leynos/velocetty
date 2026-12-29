/** @file Replay a bounded recap on a verified Electron build, separately sampling atomicity and delivery. */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Rectangle} from 'electron';
import {filmstripLaunch, parseProbeArguments, runProbe, type Probe} from '../launch';
import {detectRenderer} from '../filmstrip-queries';
import {requireRendererMatch, requiresStrictComparison} from '../filmstrip';
import {checkState} from './check';
import {checkAtomic, delivery} from './delivery';
import type {JsonObject} from '../filmstrip';
import {rates, recap} from './frames';
import fixture from './fixture.json';
import {measure, verifyWrap} from './measure';
import {collect, sample, screenBounds, subscribe} from './pictures';

const frames = recap();

async function seed({page}: Probe) {
  await page.evaluate(async () => {
    const {term} = globalThis.__baudProbe;
    term.reset();
    term.resize(18, 4);
    await new Promise<void>((resolve) => term.write('\x1B[?1049h\x1B[?25l', resolve));
  });
  await page.waitForTimeout(150);
}

async function send({page}: Probe, chunk: string) {
  await page.evaluate(
    (data) => new Promise<void>((resolve) => globalThis.__baudProbe.term.write(data, resolve)),
    chunk
  );
}

async function report({destination, build, actual}: Probe, name: string, result: JsonObject) {
  await writeFile(path.join(destination, `${name}.json`), JSON.stringify({build, actual, ...result}, null, 2));
}

async function references(probe: Probe, rect: Rectangle) {
  const pictures = [];
  for (const frame of frames) {
    await probe.page.evaluate((cols) => globalThis.__baudProbe.term.resize(cols, 4), frame.cols);
    const before = await sample(probe, rect);
    await send(probe, frame.start);
    const partial = await sample(probe, rect);
    await send(probe, frame.end);
    const after = await sample(probe, rect);
    pictures.push({index: frame.index, before, partial, after});
  }
  await report(probe, 'references', {pictures});
  for (const {before, partial, after} of pictures) {
    checkAtomic(before, partial, after, requiresStrictComparison(probe.revision));
  }
  return pictures.map((picture) => picture.after);
}

type Pass = {rect: Rectangle; reference: string[]; rate: number; round: number};
async function runRate(probe: Probe, {rect, reference, rate, round}: Pass) {
  const {page, actual} = probe;
  await seed(probe);
  await subscribe(probe, rect);
  let captured;
  let measured;
  try {
    measured = await page.evaluate(measure, {frames, rate});
    await page.waitForTimeout(200);
  } finally {
    captured = await collect(probe);
  }
  const delivered = delivery(
    reference,
    captured.map((frame) => frame.hash)
  );
  const wrapped = await page.evaluate(verifyWrap);
  const backend = await detectRenderer(page);
  await report(probe, `${round}-${rate}`, {...measured, captured, delivered, wrapped, backend});
  console.log(actual, rate, measured.submitted.length, measured.parsed.length, delivered.distinct);
  return {measured, delivered, wrapped, backend};
}

function verify(
  {actual, revision}: Probe,
  {measured, delivered, wrapped, backend}: Awaited<ReturnType<typeof runRate>>
) {
  requireRendererMatch(actual, backend);
  if (!wrapped) throw new Error('Wrap not restored');
  if (delivered.missing.includes(frames.length - 1)) throw new Error('Final frame missing from delivery');
  for (const [index, frame] of fixture.entries()) {
    checkState(frame, measured.states[index], requiresStrictComparison(revision));
  }
}

async function run(probe: Probe) {
  await seed(probe);
  const rect = await screenBounds(probe);
  const reference = await references(probe, rect);
  const results = [];
  for (let round = 0; round < probe.rounds; round++) {
    for (const rate of rates) results.push(await runRate(probe, {rect, reference, rate, round}));
  }
  for (const result of results) verify(probe, result);
}

await runProbe(parseProbeArguments(process.argv.slice(2)), run, filmstripLaunch);
