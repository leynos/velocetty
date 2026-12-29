/** @file Run the packaged four-workload schedule with observable, bounded checkpoints. */
import {summarize, counters} from './summary';
import {createFailureRecorder, type RetainFirstIncomplete} from './checkpoint-failure-evidence';
import {interact, type InteractionClock} from './interaction';
import {
  requireCompletePresentedCheckpoints,
  type AttemptedPanePresentationEvidence,
  type PaneCheckpointState,
  type PanePresentationEvidence
} from './presented';
import {
  requirePanes,
  requireTransition,
  runningWorkloads,
  sampleDue,
  workloadMarkerStatus,
  type WorkloadMarkerStatus
} from './qualification';
import {resources} from './resources';
import {appendFile} from 'node:fs/promises';
import {loadavg} from 'node:os';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {capturePaneScreens, samplePanes, captureEvidence} from './observe';
import {waitForWorkloadRasterChanges} from './checkpoints';
import {distribution, type readIntervalSnapshot, drainInterval, instrument, type InstrumentHandle} from './telemetry';
import {createWorkloadContinuity, requireWorkloadProgress, workloadCommands} from './continuity';
import {allPanesReturnedToViewport} from './selected-glyph';
import {inspectRestoredGlyphs, restorePorts} from './restore-evidence';
import {createRestoreRecorder} from './restore-failure-evidence';

type Run = {
  page: Page;
  app: ElectronApplication;
  folder: string;
  seconds: number;
  baudDir: string;
  theme: (alternate: boolean) => Promise<void>;
  clock: InteractionClock;
};

const sampleIntervalMs = 10_000;

const pane = ({page, index}: Readonly<{page: Page; index: number}>) => page.locator('.term_wrapper').nth(index);

async function launchWorkloads({page, baudDir}: Run) {
  for (const i of [0, 2, 3, 1]) {
    const name = workloadCommands[i];
    console.log('Launching', name);
    await pane({page, index: i}).click();
    await page.keyboard.type(`bash "${baudDir}/${name}.sh"`, {delay: 15});
    await page.keyboard.press('Enter');
  }
}

async function drag({page, step}: Readonly<{page: Page; step: number}>) {
  const divider = page.locator('[aria-label="Resize panes"]').first();
  const box = await divider.boundingBox();
  if (!box || box.height * box.width === 0) throw new Error('Missing divider hit area');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const delta = step % 2 === 0 ? 18 : -18;
  const before = await divider.getAttribute('aria-valuenow');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (box.width < box.height ? delta : 0), y + (box.width < box.height ? 0 : delta), {steps: 4});
  await page.mouse.up();
  return {before, after: await divider.getAttribute('aria-valuenow')};
}

async function minimize(app: ElectronApplication, clock: InteractionClock) {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].minimize());
  await clock.sleep(300);
  const minimized = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMinimized());
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
  await clock.sleep(300);
  return minimized;
}

async function replaceAuxiliaryPane(page: Page, clock: InteractionClock) {
  const panes = page.locator('.term_wrapper');
  const original = await panes.count();
  for (const [key, total] of [
    ['Control+Shift+D', original + 1],
    ['Control+Shift+W', original]
  ] as const) {
    await page.keyboard.press(key);
    await waitForCondition(async () => (await panes.count()) === total, 10_000, `Auxiliary split failed ${key}`);
    await clock.sleep(500);
  }
}

async function restore(page: Page, clock: InteractionClock) {
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => {
      const box = await pane({page, index: 0}).boundingBox();
      return Boolean(box && box.x < 0);
    },
    10_000,
    'Failed to hide original tab'
  );
  await replaceAuxiliaryPane(page, clock);
  const start = clock.now();
  await page.keyboard.press('Control+1');
  await waitForCondition(
    async () => {
      const boxes = await Promise.all([0, 1, 2, 3].map((index) => pane({page, index}).boundingBox()));
      return allPanesReturnedToViewport({boxes});
    },
    10_000,
    'Not all original pane hosts returned to the viewport'
  );
  return clock.now() - start;
}

async function readSample({app, page}: Run, state?: PaneCheckpointState[]) {
  const memory = await resources(app, page);
  const current = state ?? (await samplePanes(page));
  const contexts = await liveContexts(page);
  return {memory, load: loadavg(), contexts, state: current};
}

type Sample = Awaited<ReturnType<typeof readSample>> & {metrics: Awaited<ReturnType<typeof readIntervalSnapshot>>};
type SampleRecord = Sample & {
  step: number;
  elapsed: number;
  input: number;
  response: Awaited<ReturnType<typeof interact>>;
  transition: Awaited<ReturnType<typeof exercise>> | null;
  hashes: string[];
  presentedCheckpoints: readonly AttemptedPanePresentationEvidence[];
  stateMarkers: WorkloadMarkerStatus;
};

async function persistSample({folder, record}: Readonly<{folder: string; record: SampleRecord}>) {
  await appendFile(path.join(folder, 'samples.jsonl'), `${JSON.stringify(record)}\n`);
}

function validateSample({
  sample,
  transition
}: Readonly<{sample: Sample; transition: Awaited<ReturnType<typeof exercise>> | null}>) {
  requirePanes(sample.state, sample.contexts);
  if (transition) requireTransition(transition);
}

function summarizeSamples(
  points: ReturnType<typeof counters>[],
  presentations: number[],
  timings: number[],
  paneReturnToViewportMs: number[]
) {
  return {
    summary: summarize(points),
    presentation: distribution(presentations),
    unobserved: timings.length - presentations.length,
    inputToTwoFrames: distribution(timings),
    paneReturnToViewportMs: distribution(paneReturnToViewportMs)
  };
}

async function exercise(run: Run, sample: number, retain: ReturnType<typeof createRestoreRecorder>) {
  const step = sample / 6;
  const {page, app, theme} = run;
  const before = await samplePanes(page);
  await pane({page, index: step % 4}).click();
  const divider = await drag({page, step});
  await page.keyboard.press(step % 2 === 0 ? 'Control+=' : 'Control+0');
  await theme(step % 2 === 0);
  const minimized = await minimize(app, run.clock);
  const paneReturnToViewportMs = await restore(page, run.clock);
  const state = {step: sample, before, after: await samplePanes(page)};
  const report = await inspectRestoredGlyphs(state, restorePorts(run, retain));
  return {
    divider,
    minimized,
    paneReturnToViewportMs,
    focus: step % 4,
    zoom: step % 2 === 0 ? 'in' : 'reset',
    requestedTheme: step % 2 === 0 ? '#102438' : '#171717',
    restoreGlyphs: report.evidence,
    superseded: report.superseded,
    restoreGlyphFailure: report.failure,
    before: before.map(({webgl, canvas, dom, dpr, background, fontSize}) => ({
      webgl,
      canvas,
      dom,
      dpr,
      background,
      fontSize
    }))
  };
}

export function nextSampleDeadline({start, step, seconds}: Readonly<{start: number; step: number; seconds: number}>) {
  return start + Math.min((step + 1) * sampleIntervalMs, seconds * 1000);
}

// Bun timers can wake just before the requested interval. Keep the deadline
// independent of work duration and avoid adding a spurious final interaction.
export async function waitUntil({deadline, clock}: Readonly<{deadline: number; clock: InteractionClock}>) {
  while (clock.now() < deadline) {
    const remaining = deadline - clock.now();
    await clock.sleep(Math.max(1, Math.ceil(remaining)));
  }
}

async function measureInteraction({
  retainFirstIncomplete,
  run,
  step,
  instrument: meter,
  clock
}: Readonly<{
  run: Run;
  step: number;
  instrument: InstrumentHandle;
  clock: InteractionClock;
  retainFirstIncomplete: RetainFirstIncomplete;
}>) {
  const {page, folder} = run;
  const before = await samplePanes(page);
  const beforeFrames = await capturePaneScreens(run);
  const response = await interact({surface: run, step, folder, instrument: meter, clock});
  const {afterState, presentedCheckpoints, rasterAttempts} = await waitForWorkloadRasterChanges(
    {
      run,
      before,
      beforeFrames,
      response
    },
    retainFirstIncomplete
  );
  const readings = await readSample(run, afterState);
  const metrics = await drainInterval(meter);
  const sample = {...readings, metrics};
  return {response, sample, presentedCheckpoints, rasterAttempts};
}

export type IncompleteSample = Readonly<{step: number; reason: string}>;

// Finish the schedule and recovery so an early miss cannot censor later samples.
function recordPresentation({
  incomplete,
  step,
  evidence
}: Readonly<{incomplete: IncompleteSample[]; step: number; evidence: readonly PanePresentationEvidence[]}>) {
  try {
    requireCompletePresentedCheckpoints(evidence);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    incomplete.push({step, reason: error.message});
  }
}

export function recordMissingWorkloadMarkers({
  incomplete,
  step,
  checkpoint,
  markers
}: Readonly<{
  incomplete: IncompleteSample[];
  step: number;
  checkpoint: 'sample' | 'final';
  markers: WorkloadMarkerStatus;
}>) {
  if (markers.status === 'incomplete') {
    incomplete.push({
      step,
      reason: `${checkpoint} workload markers missing: ${markers.missing.join(', ')}`
    });
  }
}

type CollectedSamples = Readonly<{
  timings: number[];
  paneReturnToViewportMs: number[];
  presentations: number[];
  points: ReturnType<typeof counters>[];
  incompleteSamples: IncompleteSample[];
}>;

async function collectSamples({
  run,
  start,
  clock,
  continuity,
  instrument: meter
}: Readonly<{
  run: Run;
  start: number;
  clock: InteractionClock;
  continuity: ReturnType<typeof createWorkloadContinuity>;
  instrument: InstrumentHandle;
}>): Promise<CollectedSamples> {
  const {folder, seconds} = run;
  const retainFirstIncomplete = createFailureRecorder(folder);
  const retainRestore = createRestoreRecorder(folder);
  const timings: number[] = [];
  const paneReturnToViewportMs: number[] = [];
  const presentations: number[] = [];
  const points: ReturnType<typeof counters>[] = [];
  const incompleteSamples: IncompleteSample[] = [];
  for (let step = 0; sampleDue({step, elapsed: clock.now() - start, seconds}); step++) {
    console.log('Sampling', step);
    const elapsed = clock.now() - start;
    const transition = step % 6 === 0 ? await exercise(run, step, retainRestore) : null;
    if (transition) paneReturnToViewportMs.push(transition.paneReturnToViewportMs);
    if (transition?.restoreGlyphFailure) {
      incompleteSamples.push({step, reason: `Restore selected glyphs incomplete: ${transition.restoreGlyphFailure}`});
    }
    const {response, sample, presentedCheckpoints, rasterAttempts} = await measureInteraction({
      retainFirstIncomplete,
      run,
      step,
      instrument: meter,
      clock
    });
    const {input, presentationMs} = response;
    if (presentationMs !== null) presentations.push(presentationMs);
    timings.push(input);
    points.push(counters(sample));
    const hashes = step % 6 === 0 ? await captureEvidence(run, folder, `sample-${step}`) : [];
    validateSample({sample, transition});
    const stateMarkers = workloadMarkerStatus(sample.state);
    const record = {
      step,
      elapsed,
      input,
      response,
      transition,
      hashes,
      presentedCheckpoints,
      stateMarkers,
      rasterAttempts,
      ...sample
    };
    await persistSample({folder, record});
    recordMissingWorkloadMarkers({incomplete: incompleteSamples, step, checkpoint: 'sample', markers: stateMarkers});
    recordPresentation({incomplete: incompleteSamples, step, evidence: presentedCheckpoints});
    requireWorkloadProgress(continuity, sample.metrics.panes, clock.now() - start);
    await waitUntil({deadline: nextSampleDeadline({start, step, seconds}), clock});
  }
  return {timings, paneReturnToViewportMs, presentations, points, incompleteSamples};
}

/** Example: pass seconds=1800 after the startup checks for a reference run. */
export async function soak(run: Run) {
  const {page, folder} = run;
  const {clock} = run;
  const continuity = createWorkloadContinuity();
  const meter = await instrument(page);
  await launchWorkloads(run);
  await waitForCondition(
    async () => runningWorkloads(await samplePanes(page)),
    45_000,
    'Waiting for all four workload markers'
  );
  await meter.sample('begin');
  const start = clock.now();
  const collected = await collectSamples({run, start, clock, continuity, instrument: meter});
  const duration = clock.now() - start;
  const finalReadings = await readSample(run);
  const finalMetrics = await drainInterval(meter);
  const finalState = {...finalReadings, metrics: finalMetrics};
  requirePanes(finalState.state, finalState.contexts);
  const finalStateMarkers = workloadMarkerStatus(finalState.state);
  recordMissingWorkloadMarkers({
    incomplete: collected.incompleteSamples,
    step: collected.timings.length,
    checkpoint: 'final',
    markers: finalStateMarkers
  });
  const final = {...finalState, stateMarkers: finalStateMarkers};
  requireWorkloadProgress(continuity, final.metrics.panes, clock.now() - start);
  const hashes = await captureEvidence(run, folder, 'final');
  const aggregate = summarizeSamples(
    collected.points,
    collected.presentations,
    collected.timings,
    collected.paneReturnToViewportMs
  );
  return {
    duration,
    incompleteSamples: collected.incompleteSamples,
    summary: aggregate.summary,
    hashes,
    presentation: aggregate.presentation,
    unobserved: aggregate.unobserved,
    inputToTwoFrames: aggregate.inputToTwoFrames,
    paneReturnToViewportMs: aggregate.paneReturnToViewportMs,
    final
  };
}
