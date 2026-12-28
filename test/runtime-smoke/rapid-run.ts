/**
 * @file Run the rapid PTY trace as a visible reference and after a surface recovery.
 * Writer acknowledgement and parser completion are separate measurements.
 */
import {afterFailure} from '../replay/replay-profile';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {capture as terminalCapture, waitForCondition} from '../e2e/terminal-restore-probe';
import {liveContexts} from '../replay/contexts';
import {digest} from '../replay/digest';
import {paint, picture} from '../replay/presentation';
import {snapshot, resetProbe} from '../replay/probe';
import {deliver, prepare, waitForFit, waitForParser} from '../replay/pty';
import {hide, type RecoveryMode} from '../replay/surfaces';
import {localPtyFiles} from '../replay/pty-files';
import {compareRapidCaptures, requireDistinctStart, type RapidCapture} from './rapid-observation';
import {rapidParserState, rapidTrace} from './rapid-trace';
import xterm from '../../node_modules/xterm/package.json';
import nodePty from '../../app/node_modules/node-pty/package.json';

export type RapidMode = 'visible' | RecoveryMode;

type Input = {
  app: ElectronApplication;
  home: string;
  destination: string;
  mode: RapidMode;
  now: () => number;
};

async function capture(page: Page): Promise<RapidCapture<Awaited<ReturnType<typeof snapshot>>>> {
  await paint(page);
  return {state: await snapshot(page), image: await picture(page)};
}

async function screenBounds(page: Page) {
  const bounds = await page.locator('[data-e2e-restore-terminal="original"] .xterm-screen').boundingBox();
  if (!bounds) throw new Error('Original terminal is not captureCompleted');
  return {x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height};
}

async function waitForReferencePresentation(
  page: Page,
  expected: Awaited<ReturnType<typeof screenBounds>>,
  expectedOpacity: string
) {
  await waitForCondition(
    async () => {
      const actual = await screenBounds(page);
      return (
        Math.abs(expected.x - actual.x) < 0.5 &&
        Math.abs(expected.y - actual.y) < 0.5 &&
        Math.abs(expected.width - actual.width) < 0.5 &&
        Math.abs(expected.height - actual.height) < 0.5
      );
    },
    10_000,
    'Original terminal did not return to its reference bounds'
  );
  await waitForCondition(
    async () => (await terminalCapture.opacity(page)) === expectedOpacity,
    10_000,
    'Original terminal opacity did not return to its reference value'
  );
}

async function hideInExistingTab(page: Page) {
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => !(await terminalCapture.isActive(page)),
    10_000,
    'Original pane stayed active in its existing-tab hidden replay'
  );
  return async () => {
    await page.keyboard.press('Control+1');
    await waitForCondition(
      () => terminalCapture.isActive(page),
      10_000,
      'Original pane did not reactivate from its existing-tab hidden replay'
    );
  };
}

async function restoreSurface(page: Page, restore: () => Promise<void>, mode: RapidMode) {
  if (mode === 'hidden') {
    const fit = waitForFit(page);
    await restore();
    await fit;
    return;
  }
  await restore();
}

async function runtimeSample(app: ElectronApplication, page: Page) {
  const main = await app.evaluate(({app: electron, screen, BrowserWindow}) => {
    const window = BrowserWindow.getAllWindows().at(0);
    return {
      versions: process.versions,
      display: screen.getPrimaryDisplay(),
      viewport: window?.getContentSize() ?? null,
      memory: electron.getAppMetrics().map(({type, memory}) => ({type, workingSetSize: memory.workingSetSize}))
    };
  });
  return {...main, mountedWebGLContexts: await liveContexts(page)};
}

function totalWorkingSet(memory: readonly {workingSetSize: number}[]) {
  return memory.reduce((total, process) => total + process.workingSetSize, 0);
}

type Trial = Input & {page: Page; workload: ReturnType<typeof rapidTrace>; stage: (name: string) => void};

async function recordReference({app, page, home, mode, destination, workload, stage}: Trial) {
  if (mode !== 'visible') {
    stage('reference-surface-setup');
    const restoreReferenceSurface = await hide(page, app, mode);
    await restoreSurface(page, restoreReferenceSurface, mode);
  }
  stage('reference-start');
  await resetProbe(page);
  const blank = await capture(page);
  stage('reference-delivery');
  await deliver(page, home, workload.bytes, {offset: null, io: localPtyFiles});
  await waitForParser(page, workload.bytes.length);
  const reference = await capture(page);
  const referenceBounds = await screenBounds(page);
  const referenceOpacity = await terminalCapture.opacity(page);
  await writeFile(path.join(destination, 'rapid-reference.png'), reference.image);
  requireDistinctStart(blank, reference.image);
  const referenceParser = rapidParserState(reference.state);
  const referenceRuntime = await runtimeSample(app, page);

  return {reference, referenceBounds, referenceOpacity, referenceParser, referenceRuntime};
}

async function prepareScenario({app, page, mode, stage, destination}: Trial, final: Buffer) {
  stage('confirm-blank-start');
  await resetProbe(page);
  const start = await capture(page);
  await writeFile(path.join(destination, 'rapid-start.png'), start.image);
  const startImageSha256 = requireDistinctStart(start, final);
  const initialRuntime = await runtimeSample(app, page);
  let restore: (() => Promise<void>) | undefined;
  if (mode !== 'visible') {
    stage('hide-surface');
    restore = mode === 'hidden' ? await hideInExistingTab(page) : await hide(page, app, mode);
  }
  const hiddenRuntime = await runtimeSample(app, page);

  return {initialRuntime, hiddenRuntime, restore, startImageSha256};
}

async function driveBurst(
  {home, page, mode, workload, stage, now}: Trial,
  {referenceBounds, referenceOpacity}: Awaited<ReturnType<typeof recordReference>>,
  restore: Awaited<ReturnType<typeof prepareScenario>>['restore']
) {
  stage('scenario-delivery');
  const deliveryStarted = now();
  await deliver(page, home, workload.bytes, {offset: null, io: localPtyFiles});
  const writerAcknowledged = now();

  let restoreStarted: number | null = null;
  const fit = restore && mode === 'hidden' ? waitForFit(page) : Promise.resolve();
  if (restore) {
    stage('restore-surface');
    restoreStarted = now();
    await restore();
  }
  stage('parser-barrier');
  const parserReady = await waitForParser(page, workload.bytes.length).then(() => now());
  await fit;
  if (restore) await waitForReferencePresentation(page, referenceBounds, referenceOpacity);

  stage('present-final-frame');

  return {parserReady, restoreStarted, writerAcknowledged, deliveryStarted};
}

async function compareTrial(
  {app, page, destination, now}: Trial,
  {reference}: Awaited<ReturnType<typeof recordReference>>
) {
  const observed = await capture(page);
  const captureCompleted = now();
  const observedBounds = await screenBounds(page);
  const observedOpacity = await terminalCapture.opacity(page);
  await writeFile(path.join(destination, 'rapid-observed.png'), observed.image);
  const observedParser = rapidParserState(observed.state);
  const afterRuntime = await runtimeSample(app, page);
  const comparison = compareRapidCaptures(reference, observed);

  return {observed, observedBounds, observedOpacity, captureCompleted, observedParser, afterRuntime, comparison};
}

function requireMatch(comparison: ReturnType<typeof compareRapidCaptures>) {
  const matches = [
    comparison.parserTextMatch,
    comparison.cursorMatch,
    comparison.gridMatch,
    comparison.bufferMatch,
    comparison.cellStateMatch,
    comparison.imageMatch
  ];
  if (!matches.every(Boolean)) throw new Error(`Rapid PTY comparison failed: ${JSON.stringify(comparison)}`);
}

async function recordTrial(trial: Trial) {
  const {page, destination, mode, workload} = trial;
  const referenceSample = await recordReference(trial);
  const {reference, referenceBounds, referenceOpacity, referenceParser, referenceRuntime} = referenceSample;
  const {initialRuntime, hiddenRuntime, restore, startImageSha256} = await prepareScenario(trial, reference.image);
  const {parserReady, restoreStarted, writerAcknowledged, deliveryStarted} = await driveBurst(
    trial,
    referenceSample,
    restore
  );
  const {observed, observedBounds, observedOpacity, captureCompleted, observedParser, afterRuntime, comparison} =
    await compareTrial(trial, referenceSample);
  const report = {
    schemaVersion: 2,
    startImageSha256,
    mode,
    workload: {
      id: 'rapid-synchronized-redraw-v1',
      bytes: workload.bytes.length,
      sha256: workload.sha256,
      redraws: workload.redrawCount,
      finalSentinel: observedParser.lines[1]
    },
    environment: {
      electron: referenceRuntime.versions.electron,
      chromium: referenceRuntime.versions.chrome,
      xterm: xterm.version,
      nodePty: nodePty.version,
      display: referenceRuntime.display,
      viewport: referenceRuntime.viewport,
      devicePixelRatio: await page.evaluate(() => devicePixelRatio)
    },
    reference: {surfaceMode: mode, parser: referenceParser, imageSha256: digest(reference.image)},
    observed: {parser: observedParser, imageSha256: digest(observed.image)},
    comparison,
    presentation: {referenceBounds, observedBounds, referenceOpacity, observedOpacity},
    timingMs: {
      writerAcknowledgement: writerAcknowledged - deliveryStarted,
      deliveryToParserObservation: parserReady - deliveryStarted,
      restoreToParserObservation: restoreStarted === null ? null : parserReady - restoreStarted,
      restoreToCaptureCompletion: restoreStarted === null ? null : captureCompleted - restoreStarted,
      parserObservationToCaptureCompletion: captureCompleted - parserReady,
      parserWriteCallbacks: observed.state.writes.map(({lag}) => lag),
      frameIntervals: observed.state.frames
    },
    memory: {
      beforeScenario: initialRuntime.memory,
      afterScenario: afterRuntime.memory,
      totalWorkingSetKiB: {
        beforeScenario: totalWorkingSet(initialRuntime.memory),
        afterScenario: totalWorkingSet(afterRuntime.memory)
      }
    },
    contexts: {
      reference: referenceRuntime.mountedWebGLContexts,
      beforeScenario: initialRuntime.mountedWebGLContexts,
      afterHide: hiddenRuntime.mountedWebGLContexts,
      afterScenario: afterRuntime.mountedWebGLContexts
    }
  };
  await writeFile(path.join(destination, 'rapid-report.json'), JSON.stringify(report, null, 2));

  requireMatch(comparison);
  return report;
}

/** Example: runRapidReplay({mode: 'hidden', ...}) records and compares the restored PTY image. */
export async function runRapidReplay({app, home, destination, mode, now}: Input) {
  await mkdir(destination, {recursive: true});
  const page = await app.firstWindow();
  const workload = rapidTrace();
  let stage = 'prepare';
  try {
    const uninstall = await prepare(page, home, null, localPtyFiles);

    let report;
    try {
      report = await recordTrial({
        app,
        page,
        home,
        mode,
        workload,
        destination,
        now,
        stage: (name) => {
          stage = name;
        }
      });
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
      writeFile(
        path.join(destination, 'rapid-failure.json'),
        JSON.stringify({stage, mode, message, workload: {bytes: workload.bytes.length, sha256: workload.sha256}})
      )
    );
    throw error;
  }
}
