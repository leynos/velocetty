/**
 * @file Compare a recovered pane with foreground output at the same fitted geometry.
 * run.ts selects a scenario from surfaces.ts. Retain every observation before
 * enforcing the pressure.ts limits and image comparison.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {assertFrame, fingerprint, mismatch} from './compare';
import {recoveryEvidence} from './recovery-evidence';
import {settledContexts} from './settled-contexts';
import {liveContexts} from './contexts';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {metadata, mountAndRemoveFontSample} from './metrics';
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
  now: () => number;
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

type Journal = ReturnType<typeof recoveryEvidence>;
async function driveScenario(input: Input, journal: Journal) {
  const {app, page, home, mode, trace} = input;
  await journal.stage('hide');
  const restore = await hide(page, app, mode);
  const contexts = await liveContexts(page);
  const panes = await page.locator('.term_wrapper .xterm-screen:visible').count();
  // Restore on PTY writer completion. Parser backlog and the production
  // presentation deadline must remain observable during recovery.
  await journal.stage('delivery', {contexts, panes});
  const delivery = deliverSchedule(page, home, trace, {start: 0, end: trace.length, barrier: 'writer'});
  const pressure =
    mode === 'over-pool'
      ? await sampleContexts(page, delivery)
      : {schedule: await delivery, counts: [], peak: 0, observations: 0};
  const before = await snapshot(page);
  await journal.stage('restore');
  const start = input.now();
  const restoring = observeRestore(
    restore,
    () => sampleRestoreFrames(page, start, journal.sample, input.now),
    () => waitForParser(page, trace.length)
  );
  const recovery = sampleContexts(page, settle(input, restoring, start, journal));
  const {schedule, counts: restoreCounts, peak, observations: restoreObservations} = await recovery;
  const sampledPeak = Math.max(contexts, pressure.peak, peak, ...schedule.pairs.map(({mounted}) => mounted));
  return {...schedule, contexts, panes, pressure, before, restoreCounts, restoreObservations, sampledPeak};
}

async function settle(
  {page, app, now}: Input,
  restoring: ReturnType<typeof sampleRestoreFrames>,
  start: number,
  journal: Journal
) {
  const frames = await restoring;
  await journal.stage('settled-capture');
  const recovered = await readFrame(page);
  const settledLatency = now() - start;
  await journal.image('', recovered.image);
  await journal.stage('telemetry');
  const counts = await settledContexts(
    () => Promise.all([liveContexts(page), metadata(app)]),
    () => paint(page)
  );
  return {frames, recovered, settledLatency, ...counts};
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
async function measureRecovery(
  input: Input,
  scenario: Scenario,
  reference: Awaited<ReturnType<typeof runReferenceReplay>>
) {
  const {page, mode} = input;
  const {frames, recovered, pressure, ...observations} = scenario;
  const {environment, restoredContexts} = observations;
  const report = {
    mode,
    ...observations,
    schedule: pressure.schedule,
    counts: pressure.counts,
    deliveryObservations: pressure.observations,
    after: recovered.state,
    ...recoveryDecision(reference.signature, recovered.signature, frames),
    presentationSamples: frames.map(({hash, elapsed}) => ({hash, elapsed})),
    evictions: environment.fallbacks['pool-evicted'] ?? 0,
    telemetryMismatch: environment.contexts.current !== restoredContexts,
    signature: recovered.signature,
    reference: reference.signature,
    platformFonts: await mountAndRemoveFontSample(page)
  };
  return {report, recovered, reference};
}

type Measurement = Awaited<ReturnType<typeof measureRecovery>>;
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
  const journal = recoveryEvidence(input.destination, input.mode);
  const scenario = await driveScenario(input, journal);
  const {restoreCounts, pairs, sampledPeak} = scenario;
  await journal.stage('reference', {restoreCounts, pairs, sampledPeak});
  const reference = await runReferenceReplay(input, resetProbe, deliverSchedule);
  await journal.image('-reference', reference.image);
  await journal.stage('comparison', {restoreCounts, pairs});
  const measurement = await measureRecovery(input, scenario, reference);
  await writeFile(path.join(input.destination, `${input.mode}.json`), JSON.stringify(measurement.report));
  checkRecovery(measurement);
  await journal.stage('complete');
}
