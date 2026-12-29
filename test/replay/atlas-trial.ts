/**
 * @file Sequence the atlas probe and save each measurement before validation.
 * atlas.ts supplies the application and evidence adapter. The original pane
 * stays under observation through the split, fallback and restoration.
 */
import {rejectStale, verifyEnvironment, verifyMemory, verifyState} from './atlas-checks';
import {
  driveFallbackTurnover,
  obscure,
  paint,
  prepareWindowForMeasurement,
  waitForRendererFallback
} from './atlas-commands';
import {subscribeAtlasEvents, stopObserving} from './atlas-observer';
import type {AtlasEvidence} from './atlas-evidence';
import {captureAndPersist, captureSplitAndPersist, type CropDigest, type SplitState} from './atlas-capture';
import {fontPorts, mountMeasureAndRemoveSamples, type ListFontFiles, type Environment} from './atlas-fonts';
import {atlasReader, readWorkingSets, type AtlasState} from './atlas-queries';
import {digest} from './digest';
import {atlasSweep, expectedGlyphs, glyphCycle, glyphPage, verifyNaturalTurnover, verifyReturn} from './glyphs';
import type {Probe} from './launch';

export type TrialProbe = Pick<Probe, 'page' | 'app' | 'actual' | 'build'>;
type Trial = Readonly<{
  probe: TrialProbe;
  reader: ReturnType<typeof atlasReader>;
  evidence: AtlasEvidence;
  digestCrop: CropDigest;
}>;
export type Turnover = Awaited<ReturnType<typeof runTrial>>;
export type TurnoverPorts = Readonly<{obscure: typeof obscure}>;

const defaultCropDigest: CropDigest = (crop) => digest(crop);

export async function observe<T>(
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

/** Example: await turnover(trial) saves the restored frame before checking its renderer and pixels. */
export async function turnover(trial: Trial, ports?: TurnoverPorts) {
  const {probe, evidence} = trial;
  const before = await captureAndPersist(trial, 'before-hide');
  verifyState(before, probe.actual);
  let restore = await (ports ?? {obscure}).obscure(probe);
  let fallback: Readonly<{initial: SplitState; returned: SplitState}> | null = null;
  if (probe.actual === 'webgl') {
    await waitForRendererFallback(probe.page);
    const initial = await captureSplitAndPersist({...trial, app: probe.app}, 'fallback');
    restore = await driveFallbackTurnover(probe, restore);
    const returned = await captureSplitAndPersist({...trial, app: probe.app}, 'fallback-return');
    fallback = {initial, returned};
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
  verifyEnvironment(environment);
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
  await prepareWindowForMeasurement(probe);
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
