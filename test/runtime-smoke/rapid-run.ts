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

type Trial = Omit<Input, 'artifacts' | 'destination'> & {
  page: Page;
  workload: ReturnType<typeof rapidTrace>;
  stage: (name: string) => void;
};

async function recordReference({app, page, home, mode, workload, stage}: Trial) {
  if (mode !== 'visible') {
    stage('reference-surface-setup');
    const restoreReferenceSurface = await hide(page, app, mode);
    await restoreSurface(page, restoreReferenceSurface, mode);
  }
  stage('reference-start');
  await resetProbe(page);
  await paint(page);
  const blank = await readCapture(page);
  stage('reference-delivery');
  await replayPtyCommands.deliver(page, home, workload.bytes, {offset: null, io: localPtyFiles});
  await replayPtyCommands.waitForParser(page, workload.bytes.length);
  await paint(page);
  const reference = await readCapture(page);
  const referenceBounds = await screenBounds(page);
  const referenceOpacity = await terminalCapture.opacity(page);
  requireDistinctStart(blank, reference.image, workload);
  const referenceParser = requireRapidParserState(reference.state);
  const referenceRuntime = await runtimeSample(app, page);

  return {blank, reference, referenceBounds, referenceOpacity, referenceParser, referenceRuntime};
}

async function prepareScenario({app, page, mode, stage, workload}: Trial, final: Buffer) {
  stage('confirm-blank-start');
  await resetProbe(page);
  await paint(page);
  const start = await readCapture(page);
  requireDistinctStart(start, final, workload);
  const initialRuntime = await runtimeSample(app, page);
  let restore: (() => Promise<void>) | undefined;
  if (mode !== 'visible') {
    stage('hide-surface');
    restore = mode === 'hidden' ? await hideInExistingTab(page) : await hide(page, app, mode);
  }
  const hiddenRuntime = await runtimeSample(app, page);

  return {initialRuntime, hiddenRuntime, restore, start};
}

async function driveBurst(
  {home, page, mode, workload, stage, now}: Trial,
  {referenceBounds, referenceOpacity}: Awaited<ReturnType<typeof recordReference>>,
  restore: Awaited<ReturnType<typeof prepareScenario>>['restore']
) {
  stage('scenario-delivery');
  const deliveryStarted = now();
  await replayPtyCommands.deliver(page, home, workload.bytes, {offset: null, io: localPtyFiles});
  const writerAcknowledged = now();

  let restoreStarted: number | null = null;
  const fit = restore && mode === 'hidden' ? waitForFit(page, defaultPtyTimeouts.fitDebounceMs) : Promise.resolve();
  if (restore) {
    stage('restore-surface');
    restoreStarted = now();
    await restore();
  }
  stage('parser-barrier');
  const parserReady = await replayPtyCommands.waitForParser(page, workload.bytes.length).then(() => now());
  await fit;
  if (restore) await waitForReferencePresentation(page, referenceBounds, referenceOpacity);

  stage('present-final-frame');

  return {parserReady, restoreStarted, writerAcknowledged, deliveryStarted};
}

async function paintAndObserve({app, page, now}: Trial) {
  await paint(page);
  const observed = await readCapture(page);
  const captureCompleted = now();
  const observedBounds = await screenBounds(page);
  const observedOpacity = await terminalCapture.opacity(page);
  const observedParser = requireRapidParserState(observed.state);
  const afterRuntime = await runtimeSample(app, page);

  return {observed, observedBounds, observedOpacity, captureCompleted, observedParser, afterRuntime};
}

async function recordTrial(trial: Trial) {
  const {page, mode, workload, xtermVersion, nodePtyVersion} = trial;
  const referenceSample = await recordReference(trial);
  const {reference, referenceBounds, referenceOpacity, referenceParser, referenceRuntime} = referenceSample;
  const {initialRuntime, hiddenRuntime, restore, start} = await prepareScenario(trial, reference.image);
  const {parserReady, restoreStarted, writerAcknowledged, deliveryStarted} = await driveBurst(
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
    afterRuntime,
    referenceBounds,
    observedBounds,
    referenceOpacity,
    observedOpacity,
    devicePixelRatio: await page.evaluate(() => devicePixelRatio),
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

async function persistTrial(
  destination: string,
  artifacts: RapidArtifactSink,
  trial: Awaited<ReturnType<typeof recordTrial>>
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
        await recordTrial({app, page, home, mode, workload, now, stage, xtermVersion, nodePtyVersion})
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
