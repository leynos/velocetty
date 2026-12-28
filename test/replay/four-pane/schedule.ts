/** @file Run the packaged four-workload schedule with observable, bounded checkpoints. */
import {summarize, counters} from './summary';
import {interact} from './interaction';
import {
  requireCompletePresentedCheckpoints,
  type AttemptedPanePresentationEvidence,
  type PaneCheckpointState,
  type PanePresentationEvidence
} from './presented';
import {
  requirePanes,
  requireTransition,
  requireWorkloadCheckpoints,
  runningWorkloads,
  sampleDue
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
import {distribution, takeIntervalSnapshot, instrument} from './telemetry';
import {createWorkloadContinuity, recordWorkloadProgress} from './continuity';

type Run = {
  page: Page;
  app: ElectronApplication;
  folder: string;
  seconds: number;
  theme: (alternate: boolean) => Promise<void>;
};

const pane = (page: Page, index: number) => page.locator('.term_wrapper').nth(index);

async function launchWorkloads(page: Page) {
  const names = ['recap', 'notcurses', 'chafa', 'dashboard'];
  for (const i of [0, 2, 3, 1]) {
    const name = names[i];
    console.log('Launching', name);
    await pane(page, i).click();
    await page.keyboard.type(`bash "$BAUD_DIR/${name}.sh"`, {delay: 15});
    await page.keyboard.press('Enter');
  }
}

async function drag(page: Page, step: number) {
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

async function minimize(app: ElectronApplication) {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].minimize());
  await Bun.sleep(300);
  const minimized = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMinimized());
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
  await Bun.sleep(300);
  return minimized;
}

async function replaceAuxiliaryPane(page: Page) {
  const panes = page.locator('.term_wrapper');
  const original = await panes.count();
  for (const [key, total] of [
    ['Control+Shift+D', original + 1],
    ['Control+Shift+W', original]
  ] as const) {
    await page.keyboard.press(key);
    await waitForCondition(async () => (await panes.count()) === total, 10_000, `Auxiliary split failed ${key}`);
    await Bun.sleep(500);
  }
}

async function restore(page: Page) {
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => {
      const box = await pane(page, 0).boundingBox();
      return Boolean(box && box.x < 0);
    },
    10_000,
    'Failed to hide original tab'
  );
  await replaceAuxiliaryPane(page);
  const start = performance.now();
  await page.keyboard.press('Control+1');
  await waitForCondition(
    async () => {
      const box = await pane(page, 0).boundingBox();
      return Boolean(box && box.x >= 0);
    },
    10_000,
    'Failed to restore original tab'
  );
  return performance.now() - start;
}

async function readSample({app, page}: Run, state?: PaneCheckpointState[]) {
  const memory = await resources(app, page);
  const current = state ?? (await samplePanes(page));
  const contexts = await liveContexts(page);
  return {memory, load: loadavg(), contexts, state: current};
}

type Sample = Awaited<ReturnType<typeof readSample>> & {metrics: Awaited<ReturnType<typeof takeIntervalSnapshot>>};
type SampleRecord = Sample & {
  step: number;
  elapsed: number;
  input: number;
  response: Awaited<ReturnType<typeof interact>>;
  transition: Awaited<ReturnType<typeof exercise>> | null;
  hashes: string[];
  presentedCheckpoints: readonly AttemptedPanePresentationEvidence[];
};

async function persistSample(folder: string, record: SampleRecord) {
  await appendFile(path.join(folder, 'samples.jsonl'), `${JSON.stringify(record)}\n`);
}

function validateSample(sample: Sample, transition: Awaited<ReturnType<typeof exercise>> | null) {
  requirePanes(sample.state, sample.contexts);
  requireWorkloadCheckpoints(sample.state);
  if (transition) requireTransition(transition);
}

function requireWorkloadProgress(
  continuity: ReturnType<typeof createWorkloadContinuity>,
  sample: Sample,
  start: number
) {
  const stalled = recordWorkloadProgress(
    continuity,
    sample.metrics.panes.map(({bytesSubmitted}) => bytesSubmitted),
    performance.now() - start
  );
  if (stalled.length > 0) throw new Error(`Workload output stalled for ${stalled.join(', ')}`);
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

async function exercise(run: Run, step: number) {
  const {page, app, theme} = run;
  const before = await samplePanes(page);
  await pane(page, step % 4).click();
  const divider = await drag(page, step);
  await page.keyboard.press(step % 2 === 0 ? 'Control+=' : 'Control+0');
  await theme(step % 2 === 0);
  const minimized = await minimize(app);
  const paneReturnToViewportMs = await restore(page);
  return {
    divider,
    minimized,
    paneReturnToViewportMs,
    focus: step % 4,
    zoom: step % 2 === 0 ? 'in' : 'reset',
    requestedTheme: step % 2 === 0 ? '#102438' : '#171717',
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

// Bun timers can wake just before the requested interval. Keep the deadline
// independent of work duration and avoid adding a spurious final interaction.
async function waitUntil(deadline: number) {
  while (performance.now() < deadline) {
    const remaining = deadline - performance.now();
    await Bun.sleep(Math.max(1, Math.ceil(remaining)));
  }
}

async function measureInteraction(run: Run, step: number) {
  const {page, folder} = run;
  const before = await samplePanes(page);
  const beforeFrames = await capturePaneScreens(run);
  const response = await interact(run, step, folder);
  const {afterState, presentedCheckpoints, rasterAttempts} = await waitForWorkloadRasterChanges({
    run,
    before,
    beforeFrames,
    response
  });
  const readings = await readSample(run, afterState);
  // Reset only after the resource and pane reads so the interval includes capture.
  const sample = {...readings, metrics: await takeIntervalSnapshot(page)};
  return {response, sample, presentedCheckpoints, rasterAttempts};
}

type IncompleteSample = Readonly<{step: number; reason: string}>;

// Finish the schedule and recovery so an early miss cannot censor later samples.
function recordPresentation(
  incomplete: IncompleteSample[],
  step: number,
  evidence: readonly PanePresentationEvidence[]
) {
  try {
    requireCompletePresentedCheckpoints(evidence);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    incomplete.push({step, reason: error.message});
  }
}

/** Example: pass seconds=1800 after the startup checks for a reference run. */
export async function soak(run: Run) {
  const {page, folder, seconds} = run;
  const continuity = createWorkloadContinuity();
  await instrument(page);
  await launchWorkloads(page);
  await waitForCondition(
    async () => runningWorkloads(await samplePanes(page)),
    45_000,
    'Waiting for all four workload markers'
  );
  const start = performance.now();
  const timings: number[] = [];
  const paneReturnToViewportMs: number[] = [];
  const presentations: number[] = [];
  const points = [];
  const incompleteSamples: IncompleteSample[] = [];
  for (let step = 0; sampleDue({step, elapsed: performance.now() - start, seconds}); step++) {
    console.log('Sampling', step);
    const elapsed = performance.now() - start;
    const transition = step % 6 === 0 ? await exercise(run, step / 6) : null;
    if (transition) paneReturnToViewportMs.push(transition.paneReturnToViewportMs);
    const {response, sample, presentedCheckpoints, rasterAttempts} = await measureInteraction(run, step);
    const {input, presentationMs} = response;
    if (presentationMs !== null) presentations.push(presentationMs);
    timings.push(input);
    points.push(counters(sample));
    const hashes = step % 6 === 0 ? await captureEvidence(run, folder, `sample-${step}`) : [];
    const record = {
      step,
      elapsed,
      input,
      response,
      transition,
      hashes,
      presentedCheckpoints,
      rasterAttempts,
      ...sample
    };
    await persistSample(folder, record);
    validateSample(sample, transition);
    recordPresentation(incompleteSamples, step, presentedCheckpoints);
    requireWorkloadProgress(continuity, sample, start);
    const next = Math.min((step + 1) * 10_000, seconds * 1000);
    await waitUntil(start + next);
  }
  const duration = performance.now() - start;
  const finalReadings = await readSample(run);
  const final = {...finalReadings, metrics: await takeIntervalSnapshot(page)};
  requirePanes(final.state, final.contexts);
  requireWorkloadCheckpoints(final.state);
  requireWorkloadProgress(continuity, final, start);
  const hashes = await captureEvidence(run, folder, 'final');
  const aggregate = summarizeSamples(points, presentations, timings, paneReturnToViewportMs);
  return {
    duration,
    incompleteSamples,
    summary: aggregate.summary,
    hashes,
    presentation: aggregate.presentation,
    unobserved: aggregate.unobserved,
    inputToTwoFrames: aggregate.inputToTwoFrames,
    paneReturnToViewportMs: aggregate.paneReturnToViewportMs,
    final
  };
}
