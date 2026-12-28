/**
 * @file Compare a recovered pane with foreground output at the same fitted geometry.
 * run.ts selects a scenario from surfaces.ts. Retain every observation before
 * enforcing the pressure.ts limits and image comparison.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {assertFrame, fingerprint, mismatch} from './compare';
import {liveContexts} from './contexts';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {metadata, probeTemporaryFontSample} from './metrics';
import {digest, paint, picture, sampleRestoreFrames} from './presentation';
import {snapshot, resetProbe} from './probe';
import {deliverSchedule, waitForParser} from './pty';
import {hide, type RecoveryMode} from './surfaces';
import {assertPressure, sampleContexts} from './pressure';

type Input = {
  app: ElectronApplication;
  page: Page;
  home: string;
  mode: RecoveryMode;
  trace: Buffer;
  destination: string;
};

async function readFrame(page: Page) {
  await paint(page);
  const image = await picture(page);
  const state = await snapshot(page);
  return {image, state, signature: fingerprint(state, digest(image))};
}

async function runReferenceReplay({page, home, trace}: Input, reset: typeof resetProbe, send: typeof deliverSchedule) {
  await reset(page);
  await paint(page);
  await send(page, home, trace, {start: 0, end: trace.length});
  return readFrame(page);
}

function checkDelivery(state: Awaited<ReturnType<typeof snapshot>>) {
  const data = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  if (digest(data) !== manifest.rawBytes.sha256) throw new Error('Recovery delivery mismatch');
  if (
    !state.lines
      .map((line) => line.text)
      .join('')
      .includes(manifest.finalSentinel)
  )
    throw new Error('Missing sentinel');
}

async function driveScenario({app, page, home, mode, trace}: Input) {
  const restore = await hide(page, app, mode);
  const contexts = await liveContexts(page);
  const panes = await page.locator('.term_wrapper .xterm-screen:visible').count();
  // Restore on PTY writer completion. Parser backlog and the production
  // presentation deadline must remain observable during recovery.
  const delivery = deliverSchedule(page, home, trace, {start: 0, end: trace.length, barrier: 'writer'});
  const pressure = mode === 'over-pool' ? await sampleContexts(page, delivery) : {schedule: await delivery, counts: []};
  const before = await snapshot(page);
  const start = performance.now();
  const frames = await observeRestore(
    restore,
    () => sampleRestoreFrames(page, start),
    () => waitForParser(page, trace.length)
  );
  return {start, frames, contexts, panes, pressure, before};
}

/** Example: sampling starts alongside the split close, before its fit debounce finishes. */
export async function observeRestore<T>(
  restore: () => Promise<void>,
  sample: () => Promise<T>,
  parsed: () => Promise<void>
) {
  const [, frames] = await Promise.all([restore(), sample(), parsed()]);
  return frames;
}

type Signature = ReturnType<typeof fingerprint>;
/** Example: no sampled match gives null latency even when the later settled frame matches. */
export function recoveryDecision(
  reference: Signature,
  recovered: Signature,
  samples: readonly {hash: string; elapsed: number}[]
) {
  const index = samples.findIndex(({hash}) => hash === reference.picture);
  return {
    difference: mismatch(reference, recovered),
    firstCurrentSample: index === -1 ? null : index,
    latency: index === -1 ? null : samples[index].elapsed
  };
}

type Scenario = Awaited<ReturnType<typeof driveScenario>>;
async function measureRecovery(input: Input, {start, frames, contexts, panes, pressure, before}: Scenario) {
  const {app, page, mode} = input;
  const recovered = await readFrame(page);
  const settledLatency = performance.now() - start;
  const restoredContexts = await liveContexts(page);
  const reference = await runReferenceReplay(input, resetProbe, deliverSchedule);
  const environment = await metadata(app);
  const report = {
    mode,
    contexts,
    panes,
    restoredContexts,
    ...pressure,
    before,
    after: recovered.state,
    ...recoveryDecision(reference.signature, recovered.signature, frames),
    settledLatency,
    presentationSamples: frames.map(({hash, elapsed}) => ({hash, elapsed})),
    evictions: environment.fallbacks['pool-evicted'] ?? 0,
    telemetryMismatch: environment.contexts.current !== restoredContexts,
    signature: recovered.signature,
    reference: reference.signature,
    environment,
    platformFonts: await probeTemporaryFontSample(page)
  };
  return {report, recovered, reference, frames};
}

type Measurement = Awaited<ReturnType<typeof measureRecovery>>;
async function retainRecovery(destination: string, {report, recovered, reference, frames}: Measurement) {
  const {mode} = report;
  await writeFile(path.join(destination, `${mode}.json`), JSON.stringify(report));
  await writeFile(path.join(destination, `${mode}.png`), recovered.image);
  for (const [index, frame] of frames.entries()) {
    await writeFile(path.join(destination, `${mode}-sample-${index}.png`), frame.image);
  }
  await writeFile(path.join(destination, `${mode}-reference.png`), reference.image);
}

function checkRecovery({report, recovered, reference}: Measurement) {
  const {mode, latency} = report;
  checkDelivery(recovered.state);
  checkDelivery(reference.state);
  assertFrame(mode, reference.signature, recovered.signature);
  assertPressure(report);
  console.log(mode, latency, recovered.state.cursor);
}

/** Example: recovery(input) retains the comparison before enforcing recovery invariants. */
export async function recovery(input: Input) {
  const scenario = await driveScenario(input);
  const measurement = await measureRecovery(input, scenario);
  await retainRecovery(input.destination, measurement);
  checkRecovery(measurement);
}
