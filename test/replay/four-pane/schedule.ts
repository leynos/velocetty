/** @file Run the packaged four-workload schedule with observable, bounded checkpoints. */
import {summarizeSamples, counters} from './summary';
import {createFailureRecorder, type RetainFirstIncomplete} from './checkpoint-failure-evidence';
import {interact, type InteractionClock} from './interaction';
import type {AttemptedPanePresentationEvidence, PaneCheckpointState} from './presented';
import {
  requirePanes,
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
import {retainOnlyIncompleteEvidence} from './checkpoint-failure-evidence';
import {measureAndDispose} from './recovery';
import {type readIntervalSnapshot, drainInterval, installPaneMeters, type InstrumentHandle} from './telemetry';
import {createWorkloadContinuity, requireWorkloadProgress} from './continuity';

import {createRestoreRecorder} from './restore-failure-evidence';
import {launchWorkloads, exercise, type WorkloadSurface} from './workload-ui';
import {validateRecordedTransition, persistTransitionFailure, type SampleEvidence} from './sample-evidence';
import {markerFailures, scheduledSampleFailures} from './sample-policy';
import type {IncompleteSample} from './recovery';

type Run = WorkloadSurface & {
  folder: string;
  seconds: number;
  readLoadAverage: () => number[];
  logSample: (step: number) => void;
  evidence: SampleEvidence;
};

const sampleIntervalMs = 10_000;

type MeasurementSurface = Omit<Run, 'folder' | 'seconds'>;

async function readSample(
  {app, page, readLoadAverage}: Pick<Run, 'app' | 'page' | 'readLoadAverage'>,
  state?: PaneCheckpointState[]
) {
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

export function nextSampleDeadline({start, step, seconds}: Readonly<{start: number; step: number; seconds: number}>) {
  return start + Math.min((step + 1) * sampleIntervalMs, seconds * 1000);
}

type FinalAssessment = Readonly<{stateMarkers: WorkloadMarkerStatus; failures: IncompleteSample[]}>;

/** Example: assessFinalState({state, contexts: 1, step: 6}) reports missing final markers. */
export function assessFinalState({
  state,
  contexts,
  step
}: Readonly<{state: PaneCheckpointState[]; contexts: number; step: number}>): FinalAssessment {
  requirePanes(state, contexts);
  const stateMarkers = workloadMarkerStatus(state);
  return {
    stateMarkers,
    failures: markerFailures({step, checkpoint: 'final', markers: stateMarkers})
  };
}

type SoakSummaryInput<Final extends Readonly<{stateMarkers: WorkloadMarkerStatus}>> = Readonly<{
  duration: number;
  incompleteSamples: readonly IncompleteSample[];
  points: ReturnType<typeof counters>[];
  presentations: number[];
  timings: number[];
  paneReturnToViewportMs: number[];
  hashes: string[];
  final: Final;
}>;

/** Example: assembleSoakSummary copies results without changing the collected observations. */
export function assembleSoakSummary<Final extends Readonly<{stateMarkers: WorkloadMarkerStatus}>>({
  duration,
  incompleteSamples,
  points,
  presentations,
  timings,
  paneReturnToViewportMs,
  hashes,
  final
}: SoakSummaryInput<Final>) {
  const aggregate = summarizeSamples(points, presentations, timings, paneReturnToViewportMs);
  return {
    duration,
    incompleteSamples: [...incompleteSamples],
    summary: aggregate.summary,
    hashes: [...hashes],
    presentation: aggregate.presentation,
    unobserved: aggregate.unobserved,
    inputToTwoFrames: aggregate.inputToTwoFrames,
    paneReturnToViewportMs: aggregate.paneReturnToViewportMs,
    final
  };
}

// Bun timers can wake just before the requested interval. Keep the deadline
// independent of work duration and avoid adding a spurious final interaction.
export async function waitUntil({deadline, clock}: Readonly<{deadline: number; clock: InteractionClock}>) {
  while (clock.now() < deadline) {
    const remaining = deadline - clock.now();
    await clock.sleep(Math.max(1, Math.ceil(remaining)));
  }
}

async function dispatchAndMeasureInteraction({
  retainFirstIncomplete,
  run,
  step,
  instrument: meter,
  clock
}: Readonly<{
  run: MeasurementSurface;
  step: number;
  instrument: InstrumentHandle;
  clock: InteractionClock;
  retainFirstIncomplete: RetainFirstIncomplete;
}>) {
  const {page, evidence} = run;
  const before = await samplePanes(page);
  const beforeFrames = await capturePaneScreens(run);
  const response = await interact({surface: run, step, evidence, instrument: meter, clock});
  const {afterState, presentedCheckpoints, rasterAttempts, checkpointAttempts} = await waitForWorkloadRasterChanges(
    {
      before,
      beforeFrames,
      response
    },
    checkpointPorts(run, clock)
  );
  await retainOnlyIncompleteEvidence({
    presentedCheckpoints,
    failure: {attempts: checkpointAttempts, rasterAttempts, interaction: response},
    retain: retainFirstIncomplete
  });
  const readings = await readSample(run, afterState);
  const metrics = await drainInterval(meter);
  const sample = {...readings, metrics};
  return {response, sample, presentedCheckpoints, rasterAttempts};
}

type CollectedSamples = Readonly<{
  duration: number;
  finalState: Sample;
  timings: number[];
  paneReturnToViewportMs: number[];
  presentations: number[];
  points: ReturnType<typeof counters>[];
  incompleteSamples: IncompleteSample[];
}>;

/** Example: step six must persist a failed divider reading before ending the run. */
export async function scheduledTransition<T extends Parameters<typeof validateRecordedTransition>[1]['transition']>({
  step,
  elapsed,
  writer,
  perform
}: Readonly<{
  step: number;
  elapsed: () => number;
  writer: Pick<SampleEvidence, 'writeSample'>;
  perform: () => Promise<T>;
}>) {
  if (step % 6 !== 0) return null;
  let transition: T;
  try {
    transition = await perform();
  } catch (error) {
    await persistTransitionFailure(writer, {step, elapsed: elapsed(), error});
    throw error;
  }
  await validateRecordedTransition(writer, {step, elapsed: elapsed(), transition});
  return transition;
}

async function measureStep({
  run,
  step,
  start,
  clock,
  meter,
  retainFirstIncomplete,
  retainRestore
}: Readonly<{
  run: MeasurementSurface;
  step: number;
  start: number;
  clock: InteractionClock;
  meter: InstrumentHandle;
  retainFirstIncomplete: RetainFirstIncomplete;
  retainRestore: ReturnType<typeof createRestoreRecorder>;
}>) {
  const elapsed = clock.now() - start;
  const transition = await scheduledTransition({
    step,
    elapsed: () => clock.now() - start,
    writer: run.evidence,
    perform: () => exercise(run, step, retainRestore)
  });
  const measured = await dispatchAndMeasureInteraction({retainFirstIncomplete, run, step, instrument: meter, clock});
  const crops = step % 6 === 0 ? await capturePaneCrops(run) : [];
  return {step, elapsed, transition, crops, ...measured};
}

type MeasuredStep = Awaited<ReturnType<typeof measureStep>>;

function assessStep(measured: MeasuredStep) {
  const {step, transition, sample, presentedCheckpoints} = measured;
  requirePanes(sample.state, sample.contexts);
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
  evidence,
  assessed
}: Readonly<{
  evidence: Pick<SampleEvidence, 'writeSample' | 'writeCaptureEvidence'>;
  assessed: ReturnType<typeof assessStep>;
}>) {
  const {step, elapsed, transition, response, sample, presentedCheckpoints, rasterAttempts, stateMarkers, crops} =
    assessed;
  const hashes = crops.length > 0 ? await evidence.writeCaptureEvidence(`sample-${step}`, crops) : [];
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
  await evidence.writeSample(record);
  return record;
}

type OutputInterval = Parameters<typeof requireWorkloadProgress>[1];

/** Example: a short final drain inherits the previous interval's last output times. */
export async function collectIntervals<T extends {metrics: {panes: OutputInterval}}>({
  clock,
  start,
  seconds,
  sample,
  finish
}: Readonly<{
  clock: InteractionClock;
  start: number;
  seconds: number;
  sample: (step: number) => Promise<OutputInterval>;
  finish: () => Promise<T>;
}>) {
  let continuity = createWorkloadContinuity();
  for await (const step of scheduledSteps(clock, start, seconds)) {
    const panes = await sample(step);
    continuity = requireWorkloadProgress(continuity, panes, clock.now() - start);
  }
  const duration = clock.now() - start;
  const finalState = await finish();
  requireWorkloadProgress(continuity, finalState.metrics.panes, clock.now() - start);
  return {duration, finalState};
}

async function* scheduledSteps(clock: InteractionClock, start: number, seconds: number) {
  for (let step = 0; sampleDue({step, elapsed: clock.now() - start, seconds}); step++) {
    yield step;
    await waitUntil({deadline: nextSampleDeadline({start, step, seconds}), clock});
  }
}

function createSampleTotals() {
  const timings: number[] = [];
  const paneReturnToViewportMs: number[] = [];
  const presentations: number[] = [];
  const points: ReturnType<typeof counters>[] = [];
  const incompleteSamples: IncompleteSample[] = [];
  const accumulate = (record: SampleRecord, assessed: ReturnType<typeof assessStep>) => {
    if (assessed.transition) paneReturnToViewportMs.push(assessed.transition.paneReturnToViewportMs);
    if (record.response.presentationMs !== null) presentations.push(record.response.presentationMs);
    timings.push(record.input);
    points.push(counters(assessed.sample));
    incompleteSamples.push(...assessed.failures);
  };
  return {accumulate, totals: {timings, paneReturnToViewportMs, presentations, points, incompleteSamples}};
}

async function collectSamples({
  run,
  start,
  clock,
  instrument: meter,
  logSample
}: Readonly<{
  run: Run;
  start: number;
  clock: InteractionClock;
  instrument: InstrumentHandle;
  logSample: (step: number) => void;
}>): Promise<CollectedSamples> {
  const {seconds} = run;
  const retainFirstIncomplete = createFailureRecorder(run.evidence);
  const retainRestore = createRestoreRecorder(run.evidence);
  const {accumulate, totals} = createSampleTotals();
  const sample = async (step: number) => {
    logSample(step);
    const assessed = assessStep(
      await measureStep({run, step, start, clock, meter, retainFirstIncomplete, retainRestore})
    );
    const record = await persistStep({evidence: run.evidence, assessed});
    accumulate(record, assessed);
    return record.metrics.panes;
  };
  const finish = async () => ({...(await readSample(run)), metrics: await drainInterval(meter)});
  const final = await collectIntervals({clock, start, seconds, sample, finish});
  return {...final, ...totals};
}

/** Example: pass seconds=1800 after the startup checks for a reference run. */
export async function soak(run: Run) {
  const meter = await installPaneMeters(run.page);
  return measureAndDispose(() => measureWorkloads(run, meter), meter.dispose);
}

async function measureWorkloads(run: Run, meter: InstrumentHandle) {
  const {page, clock} = run;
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
    instrument: meter,
    logSample: run.logSample
  });
  const {duration, finalState} = collected;
  const finalAssessment = assessFinalState({
    state: finalState.state,
    contexts: finalState.contexts,
    step: collected.timings.length
  });
  const incompleteSamples = [...collected.incompleteSamples, ...finalAssessment.failures];
  const final = {...finalState, stateMarkers: finalAssessment.stateMarkers};
  const hashes = await run.evidence.writeCaptureEvidence('final', await capturePaneCrops(run));
  return assembleSoakSummary({
    duration,
    incompleteSamples,
    points: collected.points,
    presentations: collected.presentations,
    timings: collected.timings,
    paneReturnToViewportMs: collected.paneReturnToViewportMs,
    hashes,
    final
  });
}
