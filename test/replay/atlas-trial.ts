/**
 * @file Sequence the atlas probe and save each measurement before validation.
 * atlas.ts supplies the application and evidence adapter. The original pane
 * stays under observation through the split, fallback and restoration.
 */
import {rejectStale, verifyEnvironment, verifyMemory, verifyState} from './atlas-checks';
import {
  clearAtlas,
  driveFallbackTurnover,
  obscure,
  paint,
  prepareWindowForMeasurement,
  waitForRendererFallback,
  type WaitForAtlasCondition
} from './atlas-commands';
import {subscribeAtlasEvents, stopObserving} from './atlas-observer';
import type {AtlasEvidence} from './atlas-evidence';
import {captureAndPersist, captureSplitAndPersist, type CropDigest, type SplitState} from './atlas-capture';
import {fontPorts, mountMeasureAndRemoveSamples, type ListFontFiles, type Environment} from './atlas-fonts';
import {atlasReader, readWorkingSets, type AtlasState} from './atlas-queries';
import {digest} from './digest';
import {atlasSweep, expectedGlyphs, glyphCycle, glyphPage, verifyNaturalTurnover, verifyReturn} from './glyphs';
import type {Probe} from './launch';
import {waitForCondition} from '../testUtils/wait-for-condition';

export type TrialProbe = Pick<Probe, 'page' | 'app' | 'actual' | 'build'>;
export type AtlasTrialContext = Readonly<{
  probe: TrialProbe;
  reader: ReturnType<typeof atlasReader>;
  evidence: AtlasEvidence;
  digestCrop: CropDigest;
}>;
export type Turnover = Readonly<{
  before: AtlasState;
  fallback: Readonly<{initial: SplitState; returned: SplitState}> | null;
  restored: AtlasState;
  artifact: string;
}>;
export type TurnoverPorts = Readonly<{
  captureAndPersist: typeof captureAndPersist;
  captureSplitAndPersist: typeof captureSplitAndPersist;
  obscure: typeof obscure;
  paint: typeof paint;
  waitForRendererFallback: typeof waitForRendererFallback;
  driveFallbackTurnover: typeof driveFallbackTurnover;
  waitForCondition: WaitForAtlasCondition;
  reportTurnover: (evidence: AtlasEvidence, measurements: Turnover) => Promise<void>;
}>;
export type CyclePorts = Readonly<{
  captureAndPersist: typeof captureAndPersist;
  readWorkingSets: typeof readWorkingSets;
  paint: typeof paint;
  clearAtlas: typeof clearAtlas;
  report: (evidence: AtlasEvidence, name: string, data: unknown) => Promise<void>;
  trace: (evidence: AtlasEvidence, name: string, bytes: Buffer) => Promise<void>;
}>;

const defaultCropDigest: CropDigest = (crop) => digest(crop);

export const defaultTurnoverPorts: TurnoverPorts = {
  captureAndPersist,
  captureSplitAndPersist,
  obscure,
  paint,
  waitForRendererFallback,
  driveFallbackTurnover,
  waitForCondition,
  reportTurnover: (evidence, measurements) => evidence.report('turnover', measurements)
};

export const defaultCyclePorts: CyclePorts = {
  captureAndPersist,
  readWorkingSets,
  paint,
  clearAtlas,
  report: (evidence, name, data) => evidence.report(name, data),
  trace: (evidence, name, bytes) => evidence.trace(name, bytes)
};

export async function observe<T>(
  probe: TrialProbe,
  evidence: AtlasEvidence,
  work: (trial: AtlasTrialContext) => Promise<T>,
  digest: CropDigest = defaultCropDigest
) {
  const observer = await subscribeAtlasEvents(probe.page, probe.actual);
  try {
    return await work({probe, evidence, reader: atlasReader(probe.page, observer), digestCrop: digest});
  } finally {
    await stopObserving(observer);
  }
}

/** Example: sequenceTurnover(trial, ports) drives a hide/restore cycle and returns its captures. */
export async function sequenceTurnover(trial: AtlasTrialContext, ports: TurnoverPorts): Promise<Turnover> {
  const {probe} = trial;
  const before = await ports.captureAndPersist(trial, 'before-hide');
  let restore = await ports.obscure(probe, ports.waitForCondition);
  let fallback: Readonly<{initial: SplitState; returned: SplitState}> | null = null;
  if (probe.actual === 'webgl') {
    await ports.waitForRendererFallback(probe.page, ports.waitForCondition);
    const captureContext = {...trial, app: probe.app};
    const initial = await ports.captureSplitAndPersist(captureContext, 'fallback');
    restore = await ports.driveFallbackTurnover(probe, restore, {
      paint: ports.paint,
      obscure: ports.obscure,
      waitForRendererFallback: ports.waitForRendererFallback,
      waitForCondition: ports.waitForCondition
    });
    const returned = await ports.captureSplitAndPersist(captureContext, 'fallback-return');
    fallback = {initial, returned};
  }
  await restore();
  const restored = await ports.captureAndPersist(trial, 'before-repaint');
  return {before, fallback, restored, artifact: probe.build.artifact.sha256};
}

/** Example: verifyTurnover(measurements, 'webgl') checks the saved original and returned frames. */
export function verifyTurnover(measurements: Turnover, actual: string) {
  const {before, restored} = measurements;
  verifyState(before, actual);
  verifyState(restored, actual);
  verifyReturn(before.hash, restored.hash);
}

/** Example: turnover(trial, ports) persists and verifies the completed sequence. */
export async function turnover(trial: AtlasTrialContext, ports: TurnoverPorts): Promise<Turnover> {
  const observed = await sequenceTurnover(trial, ports);
  await ports.reportTurnover(trial.evidence, observed);
  verifyTurnover(observed, trial.probe.actual);
  return observed;
}

type CycleCapture = Readonly<{current: AtlasState; memory: Awaited<ReturnType<typeof readWorkingSets>>}>;
type NaturalTurnoverCapability = 'removal-event' | 'atlas-change-only' | null;

function naturalTurnoverCapability(cycle: number, actual: string, tracksRemoval: boolean): NaturalTurnoverCapability {
  if (cycle !== 0 || actual !== 'webgl') return null;
  return tracksRemoval ? 'removal-event' : 'atlas-change-only';
}

async function drivePaintCommands({
  trial,
  ports,
  pressure,
  forced,
  captureStale
}: Readonly<{
  trial: AtlasTrialContext;
  ports: Pick<CyclePorts, 'paint' | 'clearAtlas'>;
  pressure: string[];
  forced: boolean;
  captureStale: () => Promise<AtlasState> | undefined;
}>) {
  const {page} = trial.probe;
  for (const data of pressure) await ports.paint(page, data);
  const stale = await captureStale();
  if (forced) await ports.clearAtlas(page);
  await ports.paint(page, glyphPage(0));
  return stale;
}

async function captureAndReportCycle({
  trial,
  ports,
  initial,
  cycle,
  forced
}: Readonly<{
  trial: AtlasTrialContext;
  ports: Pick<CyclePorts, 'captureAndPersist' | 'readWorkingSets' | 'report'>;
  initial: AtlasState;
  cycle: number;
  forced: boolean;
}>): Promise<CycleCapture> {
  const {probe, evidence} = trial;
  const current = await ports.captureAndPersist(trial, String(cycle));
  const memory = await ports.readWorkingSets(probe.app);
  const naturalTurnover = naturalTurnoverCapability(cycle, probe.actual, initial.events.tracksRemoval);
  await ports.report(evidence, String(cycle), {
    actual: probe.actual,
    initial,
    current,
    memory,
    forced,
    naturalTurnover
  });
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

/** Example: runCycles(trial, environment, rounds, ports) checks turnover before forced clears. */
export async function runCycles(trial: AtlasTrialContext, environment: Environment, rounds: number, ports: CyclePorts) {
  const {probe, evidence} = trial;
  verifyEnvironment(environment);
  const cycles = Math.max(2, rounds);
  const {start, pressure, trace} = glyphCycle();
  await ports.trace(evidence, 'cycle', trace);
  await ports.paint(probe.page, start);
  const initial = await ports.captureAndPersist(trial, 'initial');
  await ports.report(evidence, 'initial', {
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
    await ports.trace(evidence, 'pressure', Buffer.from(sweep.join('')));
    for (const data of sweep) await ports.paint(probe.page, data);
  }
  for (let cycle = 0; cycle < cycles; cycle++) {
    const forced = cycle % 2 === 1;
    const stale = await drivePaintCommands({
      trial,
      ports,
      pressure,
      forced,
      captureStale: () => (cycle === 0 ? ports.captureAndPersist(trial, 'stale') : undefined)
    });
    const capture = await captureAndReportCycle({trial, ports, initial, cycle, forced});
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
      await runCycles(trial, environment, probe.rounds, defaultCyclePorts);
      return turnover(trial, defaultTurnoverPorts);
    },
    digest
  );
}
