/**
 * @file Sequence the atlas probe and save each measurement before validation.
 * atlas.ts supplies the application and evidence adapter. The original pane
 * stays under observation through the split, fallback and restoration.
 */
import {rejectStale, verifyEnvironment, verifyFallback, verifyMemory, verifyState} from './atlas-checks';
import {establish, matchGrid, obscure, paint} from './atlas-commands';
import {observeAtlasEvents, stopObserving} from './atlas-observer';
import type {AtlasEvidence} from './atlas-evidence';
import {fontPorts, mountMeasureAndRemoveSamples, type ListFontFiles, type Environment} from './atlas-fonts';
import {
  atlasReader,
  cropGlyphs,
  inactiveRenderer,
  snapshot,
  readWorkingSets,
  type AtlasState,
  type AtlasReader
} from './atlas-queries';
import {digest} from './digest';
import {atlasSweep, expectedGlyphs, glyphCycle, glyphPage, verifyNaturalTurnover, verifyReturn} from './glyphs';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import type {Renderer, Revision} from './filmstrip';
import type {Probe} from './launch';
import {openSplit} from './surfaces';

type Trial = Readonly<{probe: Probe; reader: AtlasReader; evidence: AtlasEvidence}>;
export type Turnover = Awaited<ReturnType<typeof runTrial>>;

/** Example: a measured 5.5 DOM fallback selects a DOM reference even though Canvas remains supported. */
export function fallbackReferenceRenderer(revision: Revision, actual: Renderer): Renderer {
  const required = {'5.3': 'canvas', '5.5': undefined, '6.0': 'dom'}[revision];
  if (required && actual !== required) {
    throw new Error(`xterm.js ${revision} fallback must be ${required}, observed ${actual}`);
  }
  if (revision === '5.5' && actual === 'webgl') {
    throw new Error('xterm.js 5.5 fallback must be Canvas or DOM, observed WebGL');
  }
  return actual;
}

/** Example: captureAndPersist(trial, 'fallback', true) persists the inactive pane before checks. */
export async function captureAndPersist(
  {reader, evidence}: Pick<Trial, 'reader' | 'evidence'>,
  name: string,
  inactive = false
) {
  const {png, state} = await snapshot(reader, inactive);
  await evidence.report(name, state);
  await evidence.png(name, png);
  return state;
}

async function captureSplitAndPersist({probe, evidence, reader}: Trial, name: string) {
  const {png, state} = await snapshot(reader, true);
  await evidence.report(name, state);
  await evidence.png(name, png);
  const crop = await cropGlyphs(probe.app, png, state.cols);
  const result = {...state, glyphHash: digest(crop)};
  await evidence.report(name, result);
  await evidence.png(`${name}-glyphs`, crop);
  return result;
}

type SplitState = Awaited<ReturnType<typeof captureSplitAndPersist>>;
type RestoreSplit = () => Promise<void>;
type FallbackCapture = Readonly<{initial: SplitState; returned: SplitState; restore: RestoreSplit}>;

async function waitForFallback(page: Probe['page']) {
  await waitForCondition(
    async () => (await inactiveRenderer(page)) !== 'webgl',
    20_000,
    'Original did not enter fallback while capacity was occupied'
  );
}

async function observe<T>(probe: Probe, evidence: AtlasEvidence, work: (trial: Trial) => Promise<T>) {
  const observer = await observeAtlasEvents(probe.page);
  try {
    return await work({probe, evidence, reader: atlasReader(probe.page, observer)});
  } finally {
    await stopObserving(observer);
  }
}

/** Example: compareReference launches its checks against an independent WebGL-disabled split. */
export async function compareReference(
  probe: Probe,
  evidence: AtlasEvidence,
  observed: Turnover,
  trialEvidence: AtlasEvidence
) {
  const {fallback, artifact} = observed;
  if (!fallback || artifact !== probe.build.artifact.sha256) throw new Error('Missing matching fallback trial');
  await establish(probe, false);
  await observe(probe, evidence, async (trial) => {
    await evidence.report('build', probe.build);
    await openSplit(probe.page);
    // Fitting a fresh DOM pane can yield a different grid. Transfer only the
    // measured dimensions and render the expected glyphs from the workload.
    await matchGrid(probe.page, fallback.initial);
    await paint(probe.page, glyphCycle().start);
    const state = await captureSplitAndPersist(trial, 'reference');
    await trialEvidence.report('turnover', {...observed, reference: {state, artifact}});
    verifyState(state, probe.actual, 0);
    verifyFallback(state, fallback.initial);
    verifyFallback(state, fallback.returned);
  });
}

async function captureFallback(trial: Trial, restore: RestoreSplit): Promise<FallbackCapture> {
  const {page} = trial.probe;
  await waitForFallback(page);
  const initial = await captureSplitAndPersist(trial, 'fallback');

  await paint(page, glyphPage(1));
  await paint(page, glyphPage(0));
  // Passive retries cannot evict the visible split's owner. Close it so the
  // original pane can reacquire before asking a fresh split to force fallback.
  await restore();
  const restoreAgain = await obscure(trial.probe);
  await waitForFallback(page);
  const returned = await captureSplitAndPersist(trial, 'fallback-return');

  return {initial, returned, restore: restoreAgain};
}

/** Example: await turnover(trial) saves the restored frame before checking its renderer and pixels. */
export async function turnover(trial: Trial) {
  const {probe, evidence} = trial;
  const before = await captureAndPersist(trial, 'before-hide');
  verifyState(before, probe.actual);
  let restore = await obscure(probe);
  let fallback: Readonly<{initial: SplitState; returned: SplitState}> | null = null;
  if (probe.actual === 'webgl') {
    const captured = await captureFallback(trial, restore);
    fallback = {initial: captured.initial, returned: captured.returned};
    restore = captured.restore;
  }
  await restore();
  const restored = await captureAndPersist(trial, 'before-repaint');
  const observed = {before, fallback, restored, artifact: probe.build.artifact.sha256};
  await evidence.report('turnover', observed);
  verifyState(restored, probe.actual);
  verifyReturn(before.hash, restored.hash);
  return observed;
}

async function exerciseCycle(trial: Trial, initial: AtlasState, pressure: string[], cycle: number) {
  const {
    probe: {page, app, actual},
    evidence
  } = trial;
  for (const data of pressure) await paint(page, data);
  if (cycle === 0) rejectStale(await captureAndPersist(trial, 'stale'), initial.hash);
  const forced = cycle % 2 === 1;
  if (forced) await page.evaluate(() => globalThis.__baudProbe.term.clearTextureAtlas());
  await paint(page, glyphPage(0));
  const current = await captureAndPersist(trial, String(cycle));
  const memory = await readWorkingSets(app);
  await evidence.report(String(cycle), {actual, initial, current, memory, forced});
  verifyState(current, actual);
  verifyMemory(memory);
  if (cycle === 0 && actual === 'webgl') verifyNaturalTurnover(initial.events, current.events);
  verifyReturn(initial.hash, current.hash);
}

/** Example: runCycles(trial, environment) checks natural turnover before the first forced clear. */
export async function runCycles(trial: Trial, environment: Environment) {
  const {probe, evidence} = trial;
  const {page, actual, build} = probe;
  const cycles = Math.max(2, probe.rounds);
  const {start, pressure, trace} = glyphCycle();
  await evidence.trace('cycle', trace);
  await paint(page, start);
  const initial = await captureAndPersist(trial, 'initial');
  await evidence.report('initial', {
    build,
    actual,
    ...environment,
    cycles,
    sha256: digest(trace),
    expectedGlyphs,
    initial
  });
  verifyState(initial, actual);
  verifyEnvironment(environment);
  if (actual === 'webgl') {
    const sweep = atlasSweep();
    await evidence.trace('pressure', Buffer.from(sweep.join('')));
    for (const data of sweep) await paint(page, data);
  }
  for (let cycle = 0; cycle < cycles; cycle++) await exerciseCycle(trial, initial, pressure, cycle);
}

/** Example: runTrial(probe,evidence,listInstalledFonts) records the split dimensions for the independent launch. */
export async function runTrial(probe: Probe, evidence: AtlasEvidence, listFontFiles: ListFontFiles) {
  await establish(probe);
  return observe(probe, evidence, async (trial) => {
    const environment = await mountMeasureAndRemoveSamples(fontPorts(probe.page, listFontFiles));
    await runCycles(trial, environment);
    return turnover(trial);
  });
}
