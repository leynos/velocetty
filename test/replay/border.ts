/**
 * @file Run delayed-wrap trials at the last viewport and scrolling-region cells.
 * The runner compares cursor, wrap, scroll and guard rows with the trace oracle,
 * retaining failure evidence through injected ports. replay-passes.ts invokes it.
 */
import type {ReplayBackend} from './backend-settings';
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {compareTrial, type TrialComparison} from './border-comparison';
import {type BorderDifferenceInput, type BorderEvidenceWriter, type BorderTrialRecord} from './border-evidence';
import {openBorderProbe, type BorderProbeOpener} from './border-probe';
import {
  openBorderBackendMonitor,
  type BorderBackend,
  type BorderBackendMonitor,
  type BorderBackendTransition
} from './border-backend-monitor';
import type {BorderObservation} from './border-reader';
import {borderTrace, variations, type BorderTrial} from './border-trace';

export {borderTrace, variations} from './border-trace';
export type {BorderAction, BorderCheckpoint, BorderTraceStep, BorderTrial} from './border-trace';
export {compareTrial} from './border-comparison';

export type {BorderBackend} from './border-backend-monitor';
export type BorderLogger = Pick<Console, 'log' | 'warn'>;
export type BorderRunPorts = Readonly<{
  evidence: BorderEvidenceWriter;
  logger: BorderLogger;
  openProbe?: BorderProbeOpener;
  openBackendMonitor?: (page: Page) => Promise<BorderBackendMonitor>;
}>;
export type BorderRunRequest = Readonly<{
  page: Page;
  destination: string;
  passes: number;
  requested?: ReplayBackend;
  ports: BorderRunPorts;
}>;

const backendName: Record<ReplayBackend, BorderBackend> = {webgl: 'WebGL', dom: 'DOM', canvas: 'Canvas'};

function rendererTransitionError(
  requested: ReplayBackend | undefined,
  transitions: readonly BorderBackendTransition[]
): Error {
  const expectation = requested ? `requested ${requested} renderer` : 'selected renderer';
  return new Error(`The ${expectation} changed during the delayed-wrap run: ${JSON.stringify(transitions)}`);
}

async function assertRendererStable({
  monitor,
  requested
}: Readonly<{monitor: BorderBackendMonitor; requested?: ReplayBackend}>): Promise<void> {
  const transitions = await monitor.transitions();
  if (transitions.length > 0) throw rendererTransitionError(requested, transitions);
}

/** Example: retainTrialFailure rethrows the comparison error after a failed evidence write. */
export async function retainTrialFailure({
  comparison,
  input,
  ports
}: Readonly<{comparison: TrialComparison; input: BorderDifferenceInput; ports: BorderRunPorts}>): Promise<void> {
  if (comparison.passed) return;
  try {
    await ports.evidence.difference(input);
  } catch (evidenceError) {
    // Evidence and logger failures must not mask the assertion that found a regression.
    try {
      ports.logger.warn('Could not retain delayed-wrap failure evidence', evidenceError);
    } catch {
      // Keep the comparison error as the public failure even when logging fails.
    }
  }
  throw comparison.error;
}

type TrialContext = Readonly<{
  page: Page;
  destination: string;
  backend: BorderBackend;
  monitor: BorderBackendMonitor;
  requested?: ReplayBackend;
  trial: BorderTrial;
  ports: BorderRunPorts;
}>;

async function checkTrial(context: TrialContext): Promise<BorderTrialRecord> {
  const {page, trial, ports} = context;
  const trace = borderTrace(trial);
  const probe = await (ports.openProbe ?? openBorderProbe)(page, trial);
  let record: BorderTrialRecord | undefined;
  let traceFailed = false;
  let traceError: unknown;
  try {
    const observations: BorderObservation[] = [];
    for (const [index, step] of trace.entries()) {
      await assertRendererStable(context);
      const observation = await probe.step(step.input);
      record = {trial, trace: trace.slice(0, index + 1), observed: [...observations, observation]};
      await checkCheckpoint(context, record);
      observations.push(observation);
    }
  } catch (error) {
    traceFailed = true;
    traceError = error;
  }

  await finishTrace({probe, logger: ports.logger, traceFailed, traceError});
  if (!record) throw new Error('Delayed-wrap trace contained no checkpoints');
  return record;
}

async function finishTrace({
  probe,
  logger,
  traceFailed,
  traceError
}: Readonly<{
  probe: Awaited<ReturnType<BorderProbeOpener>>;
  logger: BorderLogger;
  traceFailed: boolean;
  traceError: unknown;
}>): Promise<void> {
  try {
    await probe.close();
  } catch (finishError) {
    if (!traceFailed) throw finishError;
    try {
      logger.warn('Could not close delayed-wrap probe after trace failure', finishError);
    } catch {
      // Keep the checkpoint failure as the public error if logging also fails.
    }
  }
  if (traceFailed) throw traceError;
}

async function qualifyRenderer(
  {monitor, requested}: TrialContext,
  comparison: TrialComparison
): Promise<TrialComparison> {
  // Keep the observed checkpoint even when a context change invalidates the run.
  const transitions = await monitor.transitions();
  if (transitions.length > 0) {
    const failure = rendererTransitionError(requested, transitions);
    if (comparison.passed) throw failure;
    const error = new AggregateError([comparison.error, failure], `${comparison.error.message}. ${failure.message}`);
    return {...comparison, error};
  }
  return comparison;
}

async function checkCheckpoint(context: TrialContext, record: BorderTrialRecord) {
  const {destination, backend, page, ports} = context;
  const comparison = await qualifyRenderer(context, compareTrial(record.trace, record.observed));
  await retainTrialFailure({comparison, input: {destination, backend, page, record}, ports});
}

async function collectBorderTrials({
  page,
  destination,
  backend,
  monitor,
  requested,
  passes,
  ports
}: Readonly<{
  page: Page;
  destination: string;
  backend: BorderBackend;
  monitor: BorderBackendMonitor;
  requested?: ReplayBackend;
  passes: number;
  ports: BorderRunPorts;
}>): Promise<BorderTrialRecord[]> {
  const firstPass: BorderTrialRecord[] = [];
  for (let pass = 0; pass < passes; pass += 1) {
    for (const trial of variations()) {
      const record = await checkTrial({page, destination, backend, monitor, requested, trial, ports});
      if (pass === 0) firstPass.push(record);
    }
  }
  return firstPass;
}

function warnMonitorCloseFailure(logger: BorderLogger, error: unknown) {
  try {
    logger.warn('Could not close delayed-wrap renderer monitor after run failure', error);
  } catch {
    // Preserve the original renderer or checkpoint failure if logging also fails.
  }
}

async function closeBackendMonitor({
  monitor,
  logger,
  runFailed
}: Readonly<{monitor: BorderBackendMonitor; logger: BorderLogger; runFailed: boolean}>) {
  try {
    return await monitor.close();
  } catch (error) {
    if (!runFailed) throw error;
    warnMonitorCloseFailure(logger, error);
    return [];
  }
}

async function collectStableTrials({
  page,
  destination,
  backend,
  monitor,
  requested,
  passes,
  ports
}: Readonly<{
  page: Page;
  destination: string;
  backend: BorderBackend;
  monitor: BorderBackendMonitor;
  requested?: ReplayBackend;
  passes: number;
  ports: BorderRunPorts;
}>): Promise<BorderTrialRecord[]> {
  let trials: BorderTrialRecord[] | undefined;
  let runError: unknown;
  let runFailed = false;
  try {
    if (requested) assert.equal(backend, backendName[requested]);
    trials = await collectBorderTrials({page, destination, backend, monitor, requested, passes, ports});
    await assertRendererStable({monitor, requested});
  } catch (error) {
    runFailed = true;
    runError = error;
  }

  const transitions = await closeBackendMonitor({monitor, logger: ports.logger, runFailed});
  if (runFailed) throw runError;
  if (transitions.length > 0) throw rendererTransitionError(requested, transitions);
  assert.ok(trials, 'Delayed-wrap run produced no trial records');
  return trials;
}

/** Example: runBorderWithPorts(request) writes evidence through the supplied ports. */
export async function runBorderWithPorts({
  page,
  destination,
  passes,
  requested,
  ports
}: BorderRunRequest): Promise<void> {
  const monitor = await (ports.openBackendMonitor ?? openBorderBackendMonitor)(page);
  const backend = monitor.backend;
  const trials = await collectStableTrials({page, destination, backend, monitor, requested, passes, ports});
  await ports.evidence.report({destination, backend, passes, trials});
  ports.logger.log(backend, passes, trials.length);
}
