/**
 * @file Compare a recovered pane with foreground output at the same fitted geometry.
 * run.ts selects a scenario from surfaces.ts. Retain every observation before
 * enforcing the pressure.ts limits and image comparison.
 */
import type {ElectronApplication, Page} from 'playwright';
import {fingerprint} from './compare';
import {buildRecoveryReport} from './recovery-report';
import {verifyRecoveryVerdict} from './recovery-verdict';
export {buildRecoveryReport, recoveryDecision, recoveryTelemetry} from './recovery-report';
export {verifyRecoveryVerdict} from './recovery-verdict';
import {recoveryEvidence, retainContextEvidence, type ContextJournal} from './recovery-evidence';
import {settledContexts} from './settled-contexts';
import {liveContexts} from './contexts';
import {metadata} from './metrics';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {digest} from './digest';
import {paint, picture, sampleRestoreFrames} from './presentation';
import {snapshot, resetProbe} from './probe';
import {deliverSchedule, waitForParser} from './pty';
import {hide, type RecoveryMode} from './surfaces';
import {sampleContexts, sampledPeak} from './pressure';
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
  lang: string;
  ptyFiles: PtyFiles;
};

async function paintAndReadFrame(page: Page) {
  await paint(page);
  return readPresentedFrame(page);
}

async function readPresentedFrame(page: Page) {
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
  return paintAndReadFrame(page);
}

type Journal = ReturnType<typeof recoveryEvidence>;
const browserDriver = {hide, liveContexts, snapshot, deliverSchedule};
type Driver = typeof browserDriver;

async function hideSurface({page, app, mode}: Input, driver: Driver) {
  const restore = await driver.hide(page, app, mode);
  const contexts = await driver.liveContexts(page);
  const read = async () => {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    return driver.liveContexts(page);
  };
  const panes = await page.locator('.term_wrapper .xterm-screen:visible').count();
  return {contexts, panes, restore, read};
}

// Stop at writer completion so parser backlog remains observable on restore.
async function deliverHidden(input: Input, driver: Driver, read: () => Promise<number>, data: ContextJournal) {
  const {page, home, trace, mode} = input;
  const delivery = driver.deliverSchedule(page, home, trace, {
    start: 0,
    end: trace.length,
    barrier: 'writer',
    io: input.ptyFiles
  });
  const pressure =
    mode === 'over-pool'
      ? await sampleContexts(delivery, data.delivery, read)
      : {schedule: await delivery, counts: [], peak: 0, observations: 0};
  return {pressure, before: await driver.snapshot(page)};
}

async function recordScenario(input: Input, journal: Journal, data: ContextJournal, driver: Driver) {
  await journal.stage('hide');
  const {contexts, panes, restore, read} = await hideSurface(input, driver);
  data.initial(contexts);
  await journal.stage('delivery', {contexts, panes});
  const {pressure, before} = await deliverHidden(input, driver, read, data);
  await journal.stage('restore');
  const {page, trace} = input;
  const start = input.now();
  const restoring = observeRestore(
    restore,
    () => captureAndRetainRestoreFrames(page, start, journal.sample, input.now),
    () => waitForParser(page, trace.length)
  );
  const recovery = sampleContexts(
    captureAndPersistRestore(input, restoring, start, {journal, data}),
    data.restore,
    read
  );
  const {schedule, counts: restoreCounts, peak, observations: restoreObservations} = await recovery;
  const maximum = sampledPeak(contexts, pressure.peak, peak, schedule.pairs);
  return {...schedule, contexts, panes, pressure, before, restoreCounts, restoreObservations, sampledPeak: maximum};
}

// Persist each observation before sampling again so failure preserves the partial sequence.
async function captureAndRetainRestoreFrames(page: Page, start: number, retain: Journal['sample'], now: () => number) {
  const frames = [];
  for await (const frame of sampleRestoreFrames(page, start, now)) {
    await retain(frame);
    frames.push(frame);
  }
  return frames;
}

async function captureAndPersistRestore(
  {page, app, now, rendererUtilsPath, lang}: Input,
  restoring: ReturnType<typeof captureAndRetainRestoreFrames>,
  start: number,
  {journal, data}: {journal: Journal; data: ContextJournal}
) {
  const frames = await restoring;
  await journal.stage('settled-capture');
  const recovered = await paintAndReadFrame(page);
  const settledLatency = now() - start;
  await journal.image('', recovered.image);
  await journal.stage('telemetry');
  const counts = await settledContexts(
    () => Promise.all([liveContexts(page), metadata(app, {rendererUtilsPath, lang})]),
    () => paint(page),
    data.pair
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

/** Example: the reference must wait for all observations because it resets the terminal. */
export async function beforeReference<S, R>(observe: () => Promise<S>, resetAndReplay: () => Promise<R>) {
  const scenario = await observe();
  const reference = await resetAndReplay();
  return {scenario, reference};
}

const browserRecovery = {
  createJournal: recoveryEvidence,
  retain: retainContextEvidence,
  drive: recordScenario,
  driver: browserDriver,
  reference: (input: Input) => runReferenceReplay(input, resetProbe, deliverSchedule),
  fonts: mountMeasureAndRemoveFontSample,
  measure: buildRecoveryReport,
  verify: verifyRecoveryVerdict
};
type RecoveryPorts = typeof browserRecovery;

async function measureRecovery(input: Input, journal: Journal, data: ContextJournal, ports: RecoveryPorts) {
  const {scenario, reference} = await beforeReference(
    async () => {
      const observed = await ports.drive(input, journal, data, ports.driver);
      const {restoreCounts, pairs, sampledPeak} = observed;
      await journal.stage('reference', {restoreCounts, pairs, sampledPeak});
      return observed;
    },
    () => ports.reference(input)
  );
  const {restoreCounts, pairs} = scenario;
  await journal.image('-reference', reference.image);
  await journal.stage('comparison', {restoreCounts, pairs});
  return ports.measure(input.mode, await ports.fonts(input.page), scenario, reference);
}

/** Example: recovery(input) retains the comparison before enforcing recovery invariants. */
export async function recovery(input: Input, ports: RecoveryPorts = browserRecovery) {
  const journal = ports.createJournal(input.destination, input.mode);
  return ports.retain(input.destination, input.mode, async (data) => {
    const measurement = await measureRecovery(input, journal, data, ports);
    // Retain the measured report even when a later verdict rejects it.
    await journal.report(measurement.report);
    ports.verify(measurement);
    await journal.stage('complete');
    return measurement.report;
  });
}
