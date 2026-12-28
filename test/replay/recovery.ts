/**
 * @file Compare a recovered pane with foreground output at the same fitted geometry.
 * run.ts selects a scenario from surfaces.ts. Retain every observation before
 * enforcing the pressure.ts limits and image comparison.
 */
import type {ElectronApplication, Page} from 'playwright';
import {assertFrame, fingerprint, mismatch} from './compare';
import {recoveryEvidence, retainContextEvidence, type Observations} from './recovery-evidence';
import {settledContexts} from './settled-contexts';
import {liveContexts} from './contexts';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {metadata, mountAndRemoveFontSample} from './metrics';
import {digest, paint, picture, sampleRestoreFrames} from './presentation';
import {snapshot, resetProbe} from './probe';
import {deliverSchedule, waitForParser} from './pty';
import {hide, type RecoveryMode} from './surfaces';
import {assertPressure, sampleContexts, sampledPeak} from './pressure';
import type {PtyFiles} from './pty-files';

type Input = {
  app: ElectronApplication;
  page: Page;
  home: string;
  mode: RecoveryMode;
  trace: Buffer;
  destination: string;
  now: () => number;
  rendererUtilsPath: string;
  ptyFiles: PtyFiles;
};

async function readFrame(page: Page) {
  await paint(page);
  const image = await picture(page);
  const state = await snapshot(page);
  return {image, state, signature: fingerprint(state, digest(image))};
}

async function runReferenceReplay(
  {page, home, trace, ptyFiles}: Input,
  reset: typeof resetProbe,
  send: typeof deliverSchedule
) {
  await reset(page);
  await paint(page);
  await send(page, home, trace, {start: 0, end: trace.length, io: ptyFiles});
  return readFrame(page);
}

type DeliveryEvidence = {writes: readonly {data: string}[]; lines: readonly {text: string}[]};
function checkDelivery(state: DeliveryEvidence) {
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
async function driveScenario(input: Input, journal: Journal, data: Observations) {
  const {app, page, home, mode, trace} = input;
  await journal.stage('hide');
  const restore = await hide(page, app, mode);
  const contexts = await liveContexts(page);
  data.initial = contexts;
  const read = async () => {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    return liveContexts(page);
  };
  const panes = await page.locator('.term_wrapper .xterm-screen:visible').count();
  // Restore on PTY writer completion. Parser backlog and the production
  // presentation deadline must remain observable during recovery.
  await journal.stage('delivery', {contexts, panes});
  const delivery = deliverSchedule(page, home, trace, {
    start: 0,
    end: trace.length,
    barrier: 'writer',
    io: input.ptyFiles
  });
  const pressure =
    mode === 'over-pool'
      ? await sampleContexts(delivery, data.delivery, read)
      : {schedule: await delivery, counts: [], peak: 0, observations: 0};
  const before = await snapshot(page);
  await journal.stage('restore');
  const start = input.now();
  const restoring = observeRestore(
    restore,
    () => sampleRestoreFrames(page, start, journal.sample, input.now),
    () => waitForParser(page, trace.length)
  );
  const recovery = sampleContexts(settle(input, restoring, start, {journal, data}), data.restore, read);
  const {schedule, counts: restoreCounts, peak, observations: restoreObservations} = await recovery;
  const maximum = sampledPeak(contexts, pressure.peak, peak, schedule.pairs);
  return {...schedule, contexts, panes, pressure, before, restoreCounts, restoreObservations, sampledPeak: maximum};
}

async function settle(
  {page, app, now, rendererUtilsPath}: Input,
  restoring: ReturnType<typeof sampleRestoreFrames>,
  start: number,
  {journal, data}: {journal: Journal; data: Observations}
) {
  const frames = await restoring;
  await journal.stage('settled-capture');
  const recovered = await readFrame(page);
  const settledLatency = now() - start;
  await journal.image('', recovered.image);
  await journal.stage('telemetry');
  const counts = await settledContexts(
    () => Promise.all([liveContexts(page), metadata(app, rendererUtilsPath)]),
    () => paint(page),
    data.pairs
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

/** Example: a registration reported without a matching mounted pane flags a telemetry mismatch. */
export function recoveryTelemetry(
  environment: {fallbacks: Record<string, number>; contexts: {current: number}},
  restoredContexts: number
) {
  return {
    evictions: environment.fallbacks['pool-evicted'] ?? 0,
    telemetryMismatch: environment.contexts.current !== restoredContexts
  };
}

type RecordedFrame = {signature: Signature; state: {cursor: readonly number[]}};
type RecordedScenario = {
  recovered: RecordedFrame;
  frames: readonly {hash: string; elapsed: number}[];
  restoredContexts: number;
  environment: Parameters<typeof recoveryTelemetry>[0];
  pressure: {schedule: object; counts: number[]; observations: number};
};

/** Example: buildRecoveryReport uses only completed observations and never starts a browser probe. */
export function buildRecoveryReport<S extends RecordedScenario, R extends RecordedFrame>(
  mode: RecoveryMode,
  platformFonts: Awaited<ReturnType<typeof mountAndRemoveFontSample>>,
  scenario: S & {recovered: R},
  reference: R
) {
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
    ...recoveryTelemetry(environment, restoredContexts),
    signature: recovered.signature,
    reference: reference.signature,
    platformFonts
  };
  return {report, recovered, reference};
}

type RecoveryVerdict = {
  report: Parameters<typeof assertPressure>[0];
  recovered: {state: DeliveryEvidence; signature: Signature};
  reference: {state: DeliveryEvidence; signature: Signature};
};

/** Example: a two-context sample rejects a recovery even when its final frame matches. */
export function verifyRecoveryVerdict({report, recovered, reference}: RecoveryVerdict) {
  const {mode} = report;
  checkDelivery(recovered.state);
  checkDelivery(reference.state);
  assertFrame(mode, reference.signature, recovered.signature);
  assertPressure(report);
}

/** Example: the reference must wait for all observations because it resets the terminal. */
export async function beforeReference<S, R>(observe: () => Promise<S>, resetAndReplay: () => Promise<R>) {
  const scenario = await observe();
  const reference = await resetAndReplay();
  return {scenario, reference};
}

/** Example: recovery(input) retains the comparison before enforcing recovery invariants. */
export async function recovery(input: Input) {
  const journal = recoveryEvidence(input.destination, input.mode);
  return retainContextEvidence(input.destination, input.mode, async (data) => {
    const {scenario, reference} = await beforeReference(
      async () => {
        const scenario = await driveScenario(input, journal, data);
        const {restoreCounts, pairs, sampledPeak} = scenario;
        await journal.stage('reference', {restoreCounts, pairs, sampledPeak});
        return scenario;
      },
      () => runReferenceReplay(input, resetProbe, deliverSchedule)
    );
    const {restoreCounts, pairs} = scenario;
    await journal.image('-reference', reference.image);
    await journal.stage('comparison', {restoreCounts, pairs});
    const fonts = await mountAndRemoveFontSample(input.page);
    const measurement = buildRecoveryReport(input.mode, fonts, scenario, reference);
    // Retain the measured report even when a later verdict rejects it.
    await journal.report(measurement.report);
    verifyRecoveryVerdict(measurement);
    await journal.stage('complete');
    return measurement.report;
  });
}
