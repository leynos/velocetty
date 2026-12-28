/** @file Drive hidden-pane recovery and return browser observations without storage calls. */
import type {ElectronApplication, Page} from 'playwright';
import {fingerprint} from './compare';
import {digest} from './digest';
import {paint, picture, sampleRestoreFrames} from './presentation';
import {snapshot, resetProbe} from './probe';
import {deliverSchedule, waitForParser} from './pty';
import {hide, type RecoveryMode} from './surfaces';
import {sampleContexts, sampledPeak} from './pressure';
import {settledContexts} from './settled-contexts';
import {liveContexts} from './contexts';
import {metadata} from './metrics';
import type {ContextJournal} from './recovery-evidence';
import type {RecoveryObserver} from './recovery-observer';
import type {PtyFiles} from './pty-files';

export type RecoveryInput = Readonly<{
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
}>;

export type RecoveryBrowserPorts = Readonly<{
  hide: typeof hide;
  liveContexts: typeof liveContexts;
  snapshot: typeof snapshot;
  deliverSchedule: typeof deliverSchedule;
}>;

export type RecoveryFrame = Awaited<ReturnType<typeof readPresentedFrame>>;
export type RecoveryScenario = Awaited<ReturnType<typeof driveRecoveryScenario>>;

export const browserRecoveryPorts: RecoveryBrowserPorts = {hide, liveContexts, snapshot, deliverSchedule};

async function readPresentedFrame(page: Page) {
  const image = await picture(page);
  const state = await snapshot(page);
  return {image, state, signature: fingerprint(state, digest(image))};
}

async function paintAndReadFrame(page: Page) {
  await paint(page);
  return readPresentedFrame(page);
}

async function hideSurface({page, app, mode}: RecoveryInput, driver: RecoveryBrowserPorts) {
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
async function deliverHidden(
  input: RecoveryInput,
  driver: RecoveryBrowserPorts,
  read: () => Promise<number>,
  data: ContextJournal
) {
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

async function retainRestoreFrames(page: Page, start: number, observe: RecoveryObserver, now: () => number) {
  const frames = [];
  for await (const frame of sampleRestoreFrames(page, start, now)) {
    await observe({type: 'sample', sample: frame});
    frames.push(frame);
  }
  return frames;
}

async function captureSettledRestore({
  input,
  restoring,
  start,
  observe,
  data
}: Readonly<{
  input: RecoveryInput;
  restoring: ReturnType<typeof retainRestoreFrames>;
  start: number;
  observe: RecoveryObserver;
  data: ContextJournal;
}>) {
  const {page, app, now, rendererUtilsPath, lang} = input;
  const frames = await restoring;
  await observe({type: 'stage', stage: 'settled-capture'});
  const recovered = await paintAndReadFrame(page);
  const settledLatency = now() - start;
  await observe({type: 'image', suffix: '', image: recovered.image});
  await observe({type: 'stage', stage: 'telemetry'});
  const counts = await settledContexts(
    () => Promise.all([liveContexts(page), metadata(app, {rendererUtilsPath, lang})]),
    () => paint(page),
    data.pair
  );
  return {frames, recovered, settledLatency, ...counts};
}

/** Example: driveRecoveryScenario hides the pane, delivers the trace, restores it and returns measurements. */
export async function driveRecoveryScenario(
  input: RecoveryInput,
  observe: RecoveryObserver,
  data: ContextJournal,
  driver: RecoveryBrowserPorts = browserRecoveryPorts
) {
  await observe({type: 'stage', stage: 'hide'});
  const {contexts, panes, restore, read} = await hideSurface(input, driver);
  data.initial(contexts);
  await observe({type: 'stage', stage: 'delivery', details: {contexts, panes}});
  const {pressure, before} = await deliverHidden(input, driver, read, data);
  await observe({type: 'stage', stage: 'restore'});
  const {page, trace} = input;
  const start = input.now();
  const restoring = observeRestore(
    restore,
    () => retainRestoreFrames(page, start, observe, input.now),
    () => waitForParser(page, trace.length)
  );
  const recovery = sampleContexts(captureSettledRestore({input, restoring, start, observe, data}), data.restore, read);
  const {schedule, counts: restoreCounts, peak, observations: restoreObservations} = await recovery;
  const maximum = sampledPeak(contexts, pressure.peak, peak, schedule.pairs);
  return {...schedule, contexts, panes, pressure, before, restoreCounts, restoreObservations, sampledPeak: maximum};
}

/** Example: restore, frame sampling and parser completion run concurrently; the frame sequence is returned. */
export async function observeRestore<T>(
  restore: () => Promise<void>,
  sample: () => Promise<T>,
  parsed: () => Promise<void>
) {
  const [, frames] = await Promise.all([restore(), sample(), parsed()]);
  return frames;
}

/** Example: replay begins only after the recovery observations have finished. */
export async function runReferenceReplay(
  {page, home, trace, ptyFiles}: RecoveryInput,
  reset: typeof resetProbe = resetProbe,
  send: typeof deliverSchedule = deliverSchedule
) {
  await reset(page);
  await paint(page);
  await send(page, home, trace, {start: 0, end: trace.length, io: ptyFiles});
  return paintAndReadFrame(page);
}
