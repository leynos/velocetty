/**
 * @file Sequence the atlas probe and save each measurement before validation.
 * atlas.ts supplies the application and evidence adapter. The original pane
 * stays under observation through the split, fallback and restoration.
 */
import {rejectStale, verifyEnvironment, verifyFallback, verifyMemory, verifyState} from './atlas-checks';
import {establish, matchGrid, obscure, paint} from './atlas-commands';
import {subscribeAtlasEvents, stopObserving} from './atlas-observer';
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
import type {Probe} from './launch';
import {openSplit} from './surfaces';

type TrialProbe = Pick<Probe, 'page' | 'app' | 'actual' | 'build'>;
export type CropDigest = (crop: Buffer, frame: Buffer) => string;
type Trial = Readonly<{
  probe: TrialProbe;
  reader: AtlasReader;
  evidence: AtlasEvidence;
  digestCrop: CropDigest;
}>;
type ReferenceOptions = Readonly<{trialEvidence: AtlasEvidence; digestCrop?: CropDigest}>;
export type Turnover = Awaited<ReturnType<typeof runTrial>>;

const defaultCropDigest: CropDigest = (crop) => digest(crop);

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

type SplitCapture = Pick<Trial, 'evidence' | 'reader' | 'digestCrop'> & {
  app: Pick<Probe['app'], 'evaluate'>;
};

async function captureSplitAndPersist({app, evidence, reader, digestCrop}: SplitCapture, name: string) {
  const {png, state} = await snapshot(reader, true);
  await evidence.report(`${name}-raw`, state);
  await evidence.png(name, png);
  const crop = await cropGlyphs(app, png, state.cols);
  const result = {...state, glyphHash: digestCrop(crop, png)};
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

async function observe<T>(
  probe: TrialProbe,
  evidence: AtlasEvidence,
  work: (trial: Trial) => Promise<T>,
  digest: CropDigest = defaultCropDigest
) {
  const observer = await subscribeAtlasEvents(probe.page, probe.actual);
  try {
    return await work({probe, evidence, reader: atlasReader(probe.page, observer), digestCrop: digest});
  } finally {
    await stopObserving(observer);
  }
}

/** Example: compareReference launches checks against an independent WebGL-disabled split. */
export async function compareReference(
  probe: TrialProbe,
  evidence: AtlasEvidence,
  observed: Turnover,
  {trialEvidence, digestCrop: digest = defaultCropDigest}: ReferenceOptions
) {
  const {fallback, artifact} = observed;
  if (!fallback || artifact !== probe.build.artifact.sha256) throw new Error('Missing matching fallback trial');
  await establish(probe, false);
  await observe(
    probe,
    evidence,
    async (trial) => {
      await evidence.report('build', probe.build);
      await openSplit(probe.page);
      // Fitting a fresh DOM pane can yield a different grid. Transfer only the
      // measured dimensions and render the expected glyphs from the workload.
      await matchGrid(probe.page, fallback.initial);
      await paint(probe.page, glyphCycle().start);
      const state = await captureSplitAndPersist({...trial, app: probe.app, digestCrop: digest}, 'reference');
      await trialEvidence.report('comparison', {...observed, reference: {state, artifact}});
      verifyState(state, probe.actual, 0);
      verifyFallback(state, fallback.initial);
      verifyFallback(state, fallback.returned);
    },
    digest
  );
}

async function captureFallback(trial: Trial, restore: RestoreSplit): Promise<FallbackCapture> {
  const {probe} = trial;
  await waitForFallback(probe.page);
  const initial = await captureSplitAndPersist({...trial, app: probe.app}, 'fallback');

  await paint(probe.page, glyphPage(1));
  await paint(probe.page, glyphPage(0));
  // Passive retries cannot evict the visible split's owner. Close it so the
  // original pane can reacquire before asking a fresh split to force fallback.
  await restore();
  const restoreAgain = await obscure(probe);
  await waitForFallback(probe.page);
  const returned = await captureSplitAndPersist({...trial, app: probe.app}, 'fallback-return');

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

type CycleCapture = Readonly<{current: AtlasState; memory: Awaited<ReturnType<typeof readWorkingSets>>}>;
type NaturalTurnoverCapability = 'removal-event' | 'atlas-change-only' | null;

function naturalTurnoverCapability(cycle: number, actual: string, tracksRemoval: boolean): NaturalTurnoverCapability {
  if (cycle !== 0 || actual !== 'webgl') return null;
  return tracksRemoval ? 'removal-event' : 'atlas-change-only';
}

async function drivePaintCommands(
  trial: Trial,
  pressure: string[],
  forced: boolean,
  captureStale: () => Promise<AtlasState> | undefined
) {
  const {page} = trial.probe;
  for (const data of pressure) await paint(page, data);
  const stale = await captureStale();
  if (forced) await page.evaluate(() => globalThis.__baudProbe.term.clearTextureAtlas());
  await paint(page, glyphPage(0));
  return stale;
}

async function captureCycleMeasurements(
  trial: Trial,
  initial: AtlasState,
  cycle: number,
  forced: boolean
): Promise<CycleCapture> {
  const {probe, evidence} = trial;
  const current = await captureAndPersist(trial, String(cycle));
  const memory = await readWorkingSets(probe.app);
  const naturalTurnover = naturalTurnoverCapability(cycle, probe.actual, initial.events.tracksRemoval);
  await evidence.report(String(cycle), {actual: probe.actual, initial, current, memory, forced, naturalTurnover});
  return {current, memory};
}

type CycleVerification = Readonly<{
  initial: AtlasState;
  capture: CycleCapture;
  stale: AtlasState | undefined;
  cycle: number;
  actual: string;
}>;

function verifyCycleMeasurements({initial, capture, stale, cycle, actual}: CycleVerification) {
  if (stale) rejectStale(stale, initial.hash);
  const {current, memory} = capture;
  verifyState(current, actual);
  verifyMemory(memory);
  if (cycle === 0 && actual === 'webgl') verifyNaturalTurnover(initial.events, current.events);
  verifyReturn(initial.hash, current.hash);
}

/** Example: runCycles(trial, environment, rounds) checks natural turnover before forced clears. */
export async function runCycles(trial: Trial, environment: Environment, rounds: number) {
  const {probe, evidence} = trial;
  const cycles = Math.max(2, rounds);
  const {start, pressure, trace} = glyphCycle();
  await evidence.trace('cycle', trace);
  await paint(probe.page, start);
  const initial = await captureAndPersist(trial, 'initial');
  await evidence.report('initial', {
    build: probe.build,
    actual: probe.actual,
    ...environment,
    cycles,
    sha256: digest(trace),
    expectedGlyphs,
    initial
  });
  verifyState(initial, probe.actual);
  verifyEnvironment(environment);
  if (probe.actual === 'webgl') {
    const sweep = atlasSweep();
    await evidence.trace('pressure', Buffer.from(sweep.join('')));
    for (const data of sweep) await paint(probe.page, data);
  }
  for (let cycle = 0; cycle < cycles; cycle++) {
    const forced = cycle % 2 === 1;
    const stale = await drivePaintCommands(trial, pressure, forced, () =>
      cycle === 0 ? captureAndPersist(trial, 'stale') : undefined
    );
    const capture = await captureCycleMeasurements(trial, initial, cycle, forced);
    verifyCycleMeasurements({initial, capture, stale, cycle, actual: probe.actual});
  }
}

/** Example: runTrial(probe,evidence,listInstalledFonts) records split dimensions for the launch. */
export async function runTrial(
  probe: Probe,
  evidence: AtlasEvidence,
  listFontFiles: ListFontFiles,
  digest: CropDigest = defaultCropDigest
) {
  await establish(probe);
  return observe(
    probe,
    evidence,
    async (trial) => {
      const environment = await mountMeasureAndRemoveSamples(fontPorts(probe.page, listFontFiles));
      await runCycles(trial, environment, probe.rounds);
      return turnover(trial);
    },
    digest
  );
}
