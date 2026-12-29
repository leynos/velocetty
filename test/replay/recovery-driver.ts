/**
 * @file Drive hidden-pane recovery for recovery.ts without owning evidence storage.
 * The observer records delivery, restore images and paired context counts in event order.
 */
import type {ElectronApplication, Page} from 'playwright';
import {fingerprint} from './compare';
import {assertPacing} from './protocol';
import {digest} from './digest';
import {paint, picture, sampleRestoreFrame} from './presentation';
import {snapshot, resetProbe} from './probe';
import {replayPtyCommands} from './pty-runtime';
import {hide, type RecoveryMode} from './surfaces';
import {sampleContexts, sampledPeak} from './pressure';
import {settledContexts} from './settled-contexts';
import {liveContexts} from './contexts';
import {metadata, type MetadataInput} from './metrics';
import type {RecoveryObserver} from './recovery-observer';
import type {PtyFiles} from './pty-files';

export type RecoveryInput = Readonly<{
  app: ElectronApplication;
  page: Page;
  home: string;
  mode: RecoveryMode;
  trace: Buffer;
  now: () => number;
  rendererUtilsPath: string;
  lang: string;
  ptyFiles: PtyFiles;
}>;

export type RecoveryBrowserPorts = Readonly<{
  surface: Readonly<{
    hide: typeof hide;
    visiblePaneCount: (page: Page) => Promise<number>;
    nextFrame: (page: Page) => Promise<void>;
  }>;
  terminal: Readonly<{
    snapshot: typeof snapshot;
    deliverSchedule: typeof replayPtyCommands.deliverSchedule;
    waitForParser: typeof replayPtyCommands.waitForParser;
    resetProbe: typeof resetProbe;
    sampleRestoreFrame: typeof sampleRestoreFrame;
    paint: typeof paint;
    picture: typeof picture;
  }>;
  queries: Readonly<{readLocale: typeof replayPtyCommands.readShellLocale}>;
  telemetry: Readonly<{
    liveContexts: typeof liveContexts;
    metadata: (
      app: ElectronApplication,
      input: MetadataInput
    ) => Promise<Pick<Awaited<ReturnType<typeof metadata>>, 'contexts' | 'unownedWebGL' | 'fallbacks'>>;
    settledContexts: typeof settledContexts;
  }>;
}>;

type TerminalPorts<K extends keyof RecoveryBrowserPorts['terminal']> = {
  readonly terminal: Pick<RecoveryBrowserPorts['terminal'], K>;
};
type FramePorts = TerminalPorts<'snapshot' | 'picture' | 'paint'>;
type SurfacePorts = Pick<RecoveryBrowserPorts, 'surface'> & {
  readonly telemetry: Pick<RecoveryBrowserPorts['telemetry'], 'liveContexts'>;
};

export type RecoveryFrame = Awaited<ReturnType<typeof readPresentedFrame>>;
export type RecoveryScenario = Awaited<ReturnType<typeof driveRecoveryScenario>>;

export const browserRecoveryPorts: RecoveryBrowserPorts = {
  surface: {
    hide,
    visiblePaneCount: (page) => page.locator('.term_wrapper .xterm-screen:visible').count(),
    nextFrame: (page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  },
  terminal: {
    snapshot,
    deliverSchedule: replayPtyCommands.deliverSchedule,
    waitForParser: replayPtyCommands.waitForParser,
    resetProbe,
    sampleRestoreFrame,
    paint,
    picture
  },
  queries: {readLocale: replayPtyCommands.readShellLocale},
  telemetry: {liveContexts, metadata, settledContexts}
};

async function readPresentedFrame(page: Page, driver: TerminalPorts<'picture' | 'snapshot'>) {
  const image = await driver.terminal.picture(page);
  const state = await driver.terminal.snapshot(page);
  return {image, state, signature: fingerprint(state, digest(image))};
}

async function paintAndReadFrame(page: Page, driver: FramePorts) {
  await driver.terminal.paint(page);
  return readPresentedFrame(page, driver);
}

async function hideSurface({page, app, mode}: RecoveryInput, driver: SurfacePorts) {
  const restore = await driver.surface.hide(page, app, mode);
  const contexts = await driver.telemetry.liveContexts(page);
  const read = async () => {
    await driver.surface.nextFrame(page);
    return driver.telemetry.liveContexts(page);
  };
  const panes = await driver.surface.visiblePaneCount(page);
  return {contexts, panes, restore, read};
}

// Stop at writer completion so parser backlog remains observable on restore.
async function deliverHidden(
  input: RecoveryInput,
  driver: TerminalPorts<'deliverSchedule'>,
  read: () => Promise<number>,
  observe: RecoveryObserver
) {
  const {page, home, trace, mode} = input;
  const delivery = driver.terminal.deliverSchedule(page, home, trace, {
    start: 0,
    end: trace.length,
    barrier: 'writer',
    io: input.ptyFiles
  });
  const pressure =
    mode === 'over-pool'
      ? await sampleContexts(delivery, (count) => void observe({type: 'context', channel: 'delivery', count}), read)
      : {schedule: await delivery, counts: [], peak: 0, observations: 0};
  assertPacing(pressure.schedule.emitted, 0);
  return pressure;
}

async function retainRestoreFrames({
  page,
  start,
  observe,
  now,
  driver
}: Readonly<{
  page: Page;
  start: number;
  observe: RecoveryObserver;
  now: () => number;
  driver: TerminalPorts<'paint' | 'sampleRestoreFrame' | 'picture'>;
}>) {
  const frames = [];
  for (let index = 0; index < 8; index++) {
    await driver.terminal.paint(page);
    const frame = await driver.terminal.sampleRestoreFrame(page, start, now, driver.terminal);
    await observe({type: 'sample', sample: frame});
    await observe({type: 'stage', stage: 'restore'});
    frames.push(frame);
  }
  return frames;
}

async function captureSettledRestore({
  input,
  restoring,
  start,
  observe,
  driver
}: Readonly<{
  input: RecoveryInput;
  restoring: ReturnType<typeof retainRestoreFrames>;
  start: number;
  observe: RecoveryObserver;
  driver: FramePorts & Pick<RecoveryBrowserPorts, 'telemetry'>;
}>) {
  const {page, now} = input;
  const frames = await restoring;
  await observe({type: 'stage', stage: 'settled-capture'});
  const recovered = await paintAndReadFrame(page, driver);
  const settledLatency = now() - start;
  await observe({type: 'image', suffix: '', image: recovered.image});
  const counts = await measureSettledContexts(input, observe, driver);
  return {frames, recovered, settledLatency, ...counts};
}

async function measureSettledContexts(
  {page, app, rendererUtilsPath, lang}: RecoveryInput,
  observe: RecoveryObserver,
  driver: TerminalPorts<'paint'> & Pick<RecoveryBrowserPorts, 'telemetry'>
) {
  await observe({type: 'stage', stage: 'telemetry'});
  return driver.telemetry.settledContexts(
    () => Promise.all([driver.telemetry.liveContexts(page), driver.telemetry.metadata(app, {rendererUtilsPath, lang})]),
    () => driver.terminal.paint(page),
    (pair) => void observe({type: 'pair', pair})
  );
}

async function hideAndDeliver(
  input: RecoveryInput,
  observe: RecoveryObserver,
  driver: SurfacePorts & TerminalPorts<'deliverSchedule' | 'snapshot'> & Pick<RecoveryBrowserPorts, 'queries'>
) {
  await observe({type: 'stage', stage: 'hide'});
  const {contexts, panes, restore, read} = await hideSurface(input, driver);
  observe({type: 'context', channel: 'initial', count: contexts});
  await observe({type: 'stage', stage: 'delivery', details: {contexts, panes}});
  const deliveredPressure = await deliverHidden(input, driver, read, observe);
  const before = await driver.terminal.snapshot(input.page);
  const shellLocale = await driver.queries.readLocale(input.home, input.ptyFiles);
  const pressure = {
    ...deliveredPressure,
    schedule: {...deliveredPressure.schedule, shellLocale}
  };
  return {contexts, panes, restore, read, pressure, before};
}

async function captureRestore(
  input: RecoveryInput,
  observe: RecoveryObserver,
  driver: FramePorts & TerminalPorts<'waitForParser' | 'sampleRestoreFrame'> & Pick<RecoveryBrowserPorts, 'telemetry'>,
  {restore, read}: Pick<Awaited<ReturnType<typeof hideAndDeliver>>, 'restore' | 'read'>
) {
  await observe({type: 'stage', stage: 'restore'});
  const {page, trace} = input;
  const start = input.now();
  const restoring = restoreAndSample(
    restore,
    () => retainRestoreFrames({page, start, now: input.now, driver, observe}),
    () => driver.terminal.waitForParser(page, trace.length)
  );
  return sampleContexts(
    captureSettledRestore({input, restoring, start, observe, driver}),
    (count) => {
      void observe({type: 'context', channel: 'restore', count});
    },
    read
  );
}

/** Example: driveRecoveryScenario hides the pane, delivers the trace, restores it and returns measurements. */
export async function driveRecoveryScenario(
  input: RecoveryInput,
  observe: RecoveryObserver,
  driver: RecoveryBrowserPorts = browserRecoveryPorts
) {
  const hidden = await hideAndDeliver(input, observe, driver);
  const {contexts, panes, pressure, before} = hidden;
  const recovery = captureRestore(input, observe, driver, hidden);
  const {schedule, counts: restoreCounts, peak, observations: restoreObservations} = await recovery;
  const maximum = sampledPeak(contexts, pressure.peak, peak, schedule.pairs);
  return {...schedule, contexts, panes, pressure, before, restoreCounts, restoreObservations, sampledPeak: maximum};
}

/** Example: restore, frame sampling and parser completion run concurrently; the frame sequence is returned. */
export async function restoreAndSample<T>(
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
  driver: FramePorts & TerminalPorts<'resetProbe' | 'deliverSchedule'>
) {
  await driver.terminal.resetProbe(page);
  await driver.terminal.paint(page);
  const reference = await driver.terminal.deliverSchedule(page, home, trace, {
    start: 0,
    end: trace.length,
    io: ptyFiles
  });
  assertPacing(reference.emitted, 0);
  return paintAndReadFrame(page, driver);
}
