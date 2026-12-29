/** @file Run the packaged four-workload schedule with observable, bounded checkpoints. */
import {summarizeSamples, counters} from './summary';
import {createFailureRecorder, type RetainFirstIncomplete} from './checkpoint-failure-evidence';
import {interact, type InteractionClock} from './interaction';
import type {AttemptedPanePresentationEvidence, PaneCheckpointState} from './presented';
import {
  requirePanes,
  requireTransition,
  runningWorkloads,
  sampleDue,
  workloadMarkerStatus,
  type WorkloadMarkerStatus
} from './qualification';
import {resources} from './resources';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {capturePaneScreens, samplePanes, capturePaneCrops} from './observe';
import {waitForWorkloadRasterChanges, checkpointPorts} from './checkpoints';
import {type readIntervalSnapshot, drainInterval, instrument, type InstrumentHandle} from './telemetry';
import {createWorkloadContinuity, requireWorkloadProgress} from './continuity';
import {createRestoreRecorder} from './restore-failure-evidence';
import {launchWorkloads, exercise, type WorkloadSurface} from './workload-ui';
import {persistTransitionFailure, type SampleEvidence} from './sample-evidence';
import {markerFailures, scheduledSampleFailures} from './sample-policy';
import type {IncompleteSample} from './recovery';

type Run = WorkloadSurface & {
  folder: string;
  seconds: number;
  readLoadAverage: () => number[];
  evidence: SampleEvidence;
};

const sampleIntervalMs = 10_000;

async function readSample({app, page, readLoadAverage}: Run, state?: PaneCheckpointState[]) {
  const memory = await resources(app, page);
  const current = state ?? (await samplePanes(page));
  const contexts = await liveContexts(page);
  return {memory, load: readLoadAverage(), contexts, state: current};
}

type Sample = Awaited<ReturnType<typeof readSample>> & {metrics: Awaited<ReturnType<typeof readIntervalSnapshot>>};
export type SampleRecord = Sample & {
  step: number;
  elapsed: number;
  input: number;
  response: Awaited<ReturnType<typeof interact>>;
  transition: Awaited<ReturnType<typeof exercise>> | null;
  hashes: string[];
  presentedCheckpoints: readonly AttemptedPanePresentationEvidence[];
  rasterAttempts: Awaited<ReturnType<typeof waitForWorkloadRasterChanges>>['rasterAttempts'];
  stateMarkers: WorkloadMarkerStatus;
};

function validateSample({
  sample,
  transition
}: Readonly<{sample: Sample; transition: Awaited<ReturnType<typeof exercise>> | null}>) {
  requirePanes(sample.state, sample.contexts);
  if (transition) requireTransition(transition);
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
  const {page, evidence} = run;
  const before = await samplePanes(page);
  const beforeFrames = await capturePaneScreens(run);
  const response = await interact({surface: run, step, evidence, instrument: meter, clock});
  const {afterState, presentedCheckpoints, rasterAttempts} = await waitForWorkloadRasterChanges(
    {
      before,
      beforeFrames,
      response
    },
    checkpointPorts(run, clock, retainFirstIncomplete)
  );
  const readings = await readSample(run, afterState);
  const metrics = await drainInterval(meter);
  const sample = {...readings, metrics};
  return {response, sample, presentedCheckpoints, rasterAttempts};
}

type CollectedSamples = Readonly<{
  timings: number[];
  paneReturnToViewportMs: number[];
  presentations: number[];
  points: ReturnType<typeof counters>[];
  incompleteSamples: IncompleteSample[];
}>;

async function measureStep({
  run,
  step,
  start,
  clock,
  meter,
  retainFirstIncomplete,
  retainRestore
}: Readonly<{
  run: Run;
  step: number;
  start: number;
  clock: InteractionClock;
  meter: InstrumentHandle;
  retainFirstIncomplete: RetainFirstIncomplete;
  retainRestore: ReturnType<typeof createRestoreRecorder>;
}>) {
  const elapsed = clock.now() - start;
  let transition: Awaited<ReturnType<typeof exercise>> | null = null;
  if (step % 6 === 0) {
    try {
      transition = await exercise(run, step, retainRestore);
    } catch (error) {
      await persistTransitionFailure(run.evidence, {step, elapsed: clock.now() - start, error});
      throw error;
    }
  }
  const measured = await measureInteraction({retainFirstIncomplete, run, step, instrument: meter, clock});
  const crops = step % 6 === 0 ? await capturePaneCrops(run) : [];
  return {step, elapsed, transition, crops, ...measured};
}

type MeasuredStep = Awaited<ReturnType<typeof measureStep>>;

function assessStep(measured: MeasuredStep) {
  const {step, transition, sample, presentedCheckpoints} = measured;
  validateSample({sample, transition});
  const stateMarkers = workloadMarkerStatus(sample.state);
  const failures = scheduledSampleFailures({
    step,
    restoreGlyphFailure: transition?.restoreGlyphFailure ?? null,
    markers: stateMarkers,
    presented: presentedCheckpoints
  });
  return {...measured, stateMarkers, failures};
}

async function persistStep({
  run,
  assessed,
  continuity,
  clock,
  start
}: Readonly<{
  run: Run;
  assessed: ReturnType<typeof assessStep>;
  continuity: ReturnType<typeof createWorkloadContinuity>;
  clock: InteractionClock;
  start: number;
}>) {
  const {step, elapsed, transition, response, sample, presentedCheckpoints, rasterAttempts, stateMarkers, crops} =
    assessed;
  const hashes = crops.length > 0 ? await run.evidence.writeCaptureEvidence(`sample-${step}`, crops) : [];
  const record: SampleRecord = {
    step,
    elapsed,
    input: response.input,
    response,
    transition,
    hashes,
    presentedCheckpoints,
    stateMarkers,
    rasterAttempts,
    ...sample
  };
  await run.evidence.writeSample(record);
  requireWorkloadProgress(continuity, sample.metrics.panes, clock.now() - start);
  return record;
}

async function collectSamples({
  run,
  start,
  clock,
  continuity,
  instrument: meter,
  logSample
}: Readonly<{
  run: Run;
  start: number;
  clock: InteractionClock;
  continuity: ReturnType<typeof createWorkloadContinuity>;
  instrument: InstrumentHandle;
  logSample: (step: number) => void;
}>): Promise<CollectedSamples> {
  const {seconds} = run;
  const retainFirstIncomplete = createFailureRecorder(run.evidence);
  const retainRestore = createRestoreRecorder(run.evidence);
  const timings: number[] = [];
  const paneReturnToViewportMs: number[] = [];
  const presentations: number[] = [];
  const points: ReturnType<typeof counters>[] = [];
  const incompleteSamples: IncompleteSample[] = [];
  for (let step = 0; sampleDue({step, elapsed: clock.now() - start, seconds}); step++) {
    logSample(step);
    const assessed = assessStep(
      await measureStep({run, step, start, clock, meter, retainFirstIncomplete, retainRestore})
    );
    const record = await persistStep({run, assessed, continuity, clock, start});
    if (assessed.transition) paneReturnToViewportMs.push(assessed.transition.paneReturnToViewportMs);
    if (record.response.presentationMs !== null) presentations.push(record.response.presentationMs);
    timings.push(record.input);
    points.push(counters(assessed.sample));
    incompleteSamples.push(...assessed.failures);
    await waitUntil({deadline: nextSampleDeadline({start, step, seconds}), clock});
  }
  return {timings, paneReturnToViewportMs, presentations, points, incompleteSamples};
}

/** Example: pass seconds=1800 after the startup checks for a reference run. */
export async function soak(run: Run) {
  const {page, clock} = run;
  const continuity = createWorkloadContinuity();
  const meter = await instrument(page);
  await launchWorkloads(run);
  await waitForCondition(
    async () => runningWorkloads(await samplePanes(page)),
    45_000,
    'Waiting for all four workload markers'
  );
  await meter.startMeasuring();
  const start = clock.now();
  const collected = await collectSamples({
    run,
    start,
    clock,
    continuity,
    instrument: meter,
    logSample: (step) => console.log('Sampling', step)
  });
  const duration = clock.now() - start;
  const finalReadings = await readSample(run);
  const finalMetrics = await drainInterval(meter);
  const finalState = {...finalReadings, metrics: finalMetrics};
  requirePanes(finalState.state, finalState.contexts);
  const finalStateMarkers = workloadMarkerStatus(finalState.state);
  collected.incompleteSamples.push(
    ...markerFailures({
      step: collected.timings.length,
      checkpoint: 'final',
      markers: finalStateMarkers
    })
  );
  const final = {...finalState, stateMarkers: finalStateMarkers};
  requireWorkloadProgress(continuity, final.metrics.panes, clock.now() - start);
  const hashes = await run.evidence.writeCaptureEvidence('final', await capturePaneCrops(run));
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
