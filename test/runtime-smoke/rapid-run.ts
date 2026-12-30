/**
 * @file Run the rapid PTY trace as a visible reference and after a surface recovery.
 * Writer acknowledgement and parser completion are separate measurements.
 */
import {afterFailure} from '../replay/replay-profile';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {capture as terminalCapture} from '../e2e/terminal-restore-probe';
import {digest} from '../replay/digest';
import {readCapture, screenBounds, runtimeSample} from './rapid-capture';
import {hideInExistingTab, restoreSurface, waitForReferencePresentation} from './rapid-surface';
import {paint} from '../replay/presentation';
import {resetProbe} from '../replay/probe';
import {replayPtyCommands} from '../replay/pty-runtime';
import {waitForFit} from '../replay/pty-fit';
import {defaultPtyTimeouts} from '../replay/pty-options';
import {hide} from '../replay/surfaces';
import {localPtyFiles} from '../replay/pty-files';
import {requireDistinctStart, rapidComparisonMatches, type compareRapidCaptures} from './rapid-observation';
import type {RapidMode} from './rapid-arguments';
import {buildRapidReport} from './rapid-report';
import {requireRapidParserState, rapidTrace} from './rapid-trace';
export type {RapidMode} from './rapid-arguments';

export type RapidArtifactSink = {
  writePng: (target: string, image: Buffer) => Promise<void>;
  writeJson: (target: string, json: string) => Promise<void>;
};

type Input = {
  app: ElectronApplication;
  home: string;
  destination: string;
  mode: RapidMode;
  artifacts: RapidArtifactSink;
  now: () => number;
  xtermVersion: string;
  nodePtyVersion: string;
};

type Workload = ReturnType<typeof rapidTrace>;

function electronReplayPorts(app: ElectronApplication, page: Page, home: string, workload: Workload) {
  return {
    reset: () => resetProbe(page),
    paint: () => paint(page),
    capture: () => readCapture(page),
    bounds: () => screenBounds(page),
    opacity: () => terminalCapture.opacity(page),
    runtime: () => runtimeSample(app, page),
    hide: (mode: Exclude<RapidMode, 'visible'>) => hide(page, app, mode),
    hideExisting: () => hideInExistingTab(page),
    isActive: () => terminalCapture.isActive(page),
    restore: (restore: () => Promise<void>, mode: RapidMode) => restoreSurface(page, restore, mode),
    present: (bounds: Awaited<ReturnType<typeof screenBounds>>, opacity: string) =>
      waitForReferencePresentation(page, bounds, opacity),
    fit: () => waitForFit(page, defaultPtyTimeouts.fitDebounceMs),
    deliver: async () => {
      await replayPtyCommands.deliver(page, home, workload.bytes, {offset: null, io: localPtyFiles});
    },
    barrier: async () => {
      await replayPtyCommands.waitForParser(page, workload.bytes.length);
    }
  };
}

type ReplayPorts = ReturnType<typeof electronReplayPorts>;
type Trial = Pick<Input, 'mode' | 'now' | 'xtermVersion' | 'nodePtyVersion'> & {
  ports: ReplayPorts;
  workload: Workload;
  stage: (name: string) => void;
};

async function captureReference({ports, mode, workload, stage}: Pick<Trial, 'ports' | 'mode' | 'workload' | 'stage'>) {
  if (mode !== 'visible') {
    stage('reference-surface-setup');
    const restoreReferenceSurface = await ports.hide(mode);
    await ports.restore(restoreReferenceSurface, mode);
  }
  stage('reference-start');
  await ports.reset();
  await ports.paint();
  const blank = await ports.capture();
  stage('reference-delivery');
  await ports.deliver();
  await ports.barrier();
  await ports.paint();
  const reference = await ports.capture();
  const referenceBounds = await ports.bounds();
  const referenceOpacity = await ports.opacity();
  requireDistinctStart(blank, reference.image, workload);
  const referenceParser = requireRapidParserState(reference.state);
  const referenceRuntime = await ports.runtime();

  return {blank, reference, referenceBounds, referenceOpacity, referenceParser, referenceRuntime};
}

async function resetAndHideScenario(
  {ports, mode, stage, workload}: Pick<Trial, 'ports' | 'mode' | 'workload' | 'stage'>,
  final: Buffer
) {
  stage('confirm-blank-start');
  await ports.reset();
  await ports.paint();
  const start = await ports.capture();
  requireDistinctStart(start, final, workload);
  const initialRuntime = await ports.runtime();
  let restore: (() => Promise<void>) | undefined;
  if (mode !== 'visible') {
    stage('hide-surface');
    restore = mode === 'hidden' ? await ports.hideExisting() : await ports.hide(mode);
  }
  const hiddenRuntime = await ports.runtime();

  return {initialRuntime, hiddenRuntime, restore, start};
}

type BurstPorts = Pick<ReplayPorts, 'isActive' | 'deliver' | 'barrier' | 'fit' | 'present'>;
type BurstInput = Pick<Trial, 'mode' | 'stage' | 'now'> & {ports: BurstPorts};

async function deliverWithActivity({ports, mode, stage, now}: BurstInput) {
  stage('scenario-delivery');
  const before = mode === 'hidden' ? await ports.isActive() : null;
  if (before) throw new Error('Original pane was active before hidden delivery');
  const deliveryStarted = now();
  await ports.deliver();
  const writerAcknowledged = now();
  const deliveryActivity = before === null ? null : {before, after: await ports.isActive()};
  if (deliveryActivity?.after) throw new Error('Original pane was active after hidden delivery');

  return {writerAcknowledged, deliveryStarted, deliveryActivity};
}

/** Example: a hidden burst begins waiting for fit before restoring its pane. */
export async function driveBurst(
  input: BurstInput,
  {
    referenceBounds,
    referenceOpacity
  }: Pick<Awaited<ReturnType<typeof captureReference>>, 'referenceBounds' | 'referenceOpacity'>,
  restore: Awaited<ReturnType<typeof resetAndHideScenario>>['restore']
) {
  const {ports, mode, stage, now} = input;
  const {writerAcknowledged, deliveryStarted, deliveryActivity} = await deliverWithActivity(input);

  let restoreStarted: number | null = null;
  const fit = restore && mode === 'hidden' ? ports.fit() : Promise.resolve();
  if (restore) {
    stage('restore-surface');
    restoreStarted = now();
    await restore();
  }
  stage('parser-barrier');
  const parserReady = await ports.barrier().then(() => now());
  await fit;
  if (restore) await ports.present(referenceBounds, referenceOpacity);

  stage('present-final-frame');

  return {parserReady, restoreStarted, writerAcknowledged, deliveryStarted, deliveryActivity};
}

async function paintAndObserve({ports, now}: Pick<Trial, 'ports' | 'now'>) {
  await ports.paint();
  const observed = await ports.capture();
  const captureCompleted = now();
  const observedBounds = await ports.bounds();
  const observedOpacity = await ports.opacity();
  const observedParser = requireRapidParserState(observed.state);
  const afterRuntime = await ports.runtime();

  return {observed, observedBounds, observedOpacity, captureCompleted, observedParser, afterRuntime};
}

async function recordTrial(trial: Trial) {
  const {mode, workload, xtermVersion, nodePtyVersion} = trial;
  const referenceSample = await captureReference(trial);
  const {reference, referenceBounds, referenceOpacity, referenceParser, referenceRuntime} = referenceSample;
  const {initialRuntime, hiddenRuntime, restore, start} = await resetAndHideScenario(trial, reference.image);
  const {parserReady, restoreStarted, writerAcknowledged, deliveryStarted, deliveryActivity} = await driveBurst(
    trial,
    referenceSample,
    restore
  );
  const {observed, observedBounds, observedOpacity, captureCompleted, observedParser, afterRuntime} =
    await paintAndObserve(trial);
  const report = buildRapidReport({
    mode,
    workload,
    startImageSha256: digest(start.image),
    reference,
    observed,
    referenceParser,
    observedParser,
    referenceRuntime,
    initialRuntime,
    hiddenRuntime,
    deliveryActivity,
    afterRuntime,
    referenceBounds,
    observedBounds,
    referenceOpacity,
    observedOpacity,
    devicePixelRatio: observed.devicePixelRatio ?? 1,
    xtermVersion,
    nodePtyVersion,
    timings: {deliveryStarted, writerAcknowledged, parserReady, restoreStarted, captureCompleted}
  });

  return {
    report,
    blank: referenceSample.blank.image,
    reference: reference.image,
    start: start.image,
    observed: observed.image
  };
}

/** Example: persistTrial writes the four frames and their report to the selected sink. */
export async function persistTrial<Report>(
  destination: string,
  artifacts: RapidArtifactSink,
  trial: {report: Report; blank: Buffer; reference: Buffer; start: Buffer; observed: Buffer}
) {
  await artifacts.writePng(path.join(destination, 'rapid-reference-start.png'), trial.blank);
  await artifacts.writePng(path.join(destination, 'rapid-reference.png'), trial.reference);
  await artifacts.writePng(path.join(destination, 'rapid-start.png'), trial.start);
  await artifacts.writePng(path.join(destination, 'rapid-observed.png'), trial.observed);
  await artifacts.writeJson(path.join(destination, 'rapid-report.json'), JSON.stringify(trial.report, null, 2));
  return trial.report;
}

/** Example: requireRapidMatch(report.comparison) rejects even a single differing field. */
function requireRapidMatch(comparison: ReturnType<typeof compareRapidCaptures>) {
  if (!rapidComparisonMatches(comparison)) {
    throw new Error(`Rapid PTY comparison failed: ${JSON.stringify(comparison)}`);
  }
}

/** Example: runRapidReplay({mode: 'hidden', ...}) records and compares the restored PTY image. */
export async function runRapidReplay({
  app,
  home,
  destination,
  mode,
  artifacts,
  now,
  xtermVersion,
  nodePtyVersion
}: Input) {
  const page = await app.firstWindow();
  const workload = rapidTrace();
  return runRapidTrial({
    destination,
    mode,
    artifacts,
    workload,
    prepare: () => replayPtyCommands.prepare(page, home, null, localPtyFiles),
    record: async (stage) =>
      persistTrial(
        destination,
        artifacts,
        await recordTrial({
          ports: electronReplayPorts(app, page, home, workload),
          mode,
          workload,
          now,
          stage,
          xtermVersion,
          nodePtyVersion
        })
      )
  });
}

type TrialPorts<Report> = Pick<Input, 'destination' | 'mode'> & {
  artifacts: Pick<RapidArtifactSink, 'writeJson'>;
  workload: ReturnType<typeof rapidTrace>;
  prepare: () => Promise<() => Promise<void>>;
  record: (stage: (name: string) => void) => Promise<Report>;
};

/** Example: a cursor mismatch in a hidden trial records a comparison failure before rejecting. */
export async function runRapidTrial<Report extends Pick<ReturnType<typeof buildRapidReport>, 'comparison'>>({
  destination,
  mode,
  artifacts,
  workload,
  prepare,
  record
}: TrialPorts<Report>) {
  let stage = 'prepare';
  try {
    const uninstall = await prepare();
    let report;
    try {
      report = await record((name) => {
        stage = name;
      });
      stage = 'compare';
      requireRapidMatch(report.comparison);
    } catch (error) {
      await afterFailure('uninstall probe', uninstall);
      throw error;
    }
    stage = 'uninstall';
    await uninstall();
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 1000) : 'Unknown rapid replay failure';
    await afterFailure('write report', () =>
      artifacts.writeJson(
        path.join(destination, 'rapid-failure.json'),
        JSON.stringify({stage, mode, message, workload: {bytes: workload.bytes.length, sha256: workload.sha256}})
      )
    );
    throw error;
  }
}
