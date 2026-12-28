/**
 * @file Run delayed-wrap trials at the last viewport and scrolling-region cells.
 * The runner compares cursor, wrap, scroll and guard rows with the trace oracle,
 * retaining failure evidence through injected ports. replay-passes.ts invokes it.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {compareTrial, type TrialComparison} from './border-comparison';
import {
  fileBorderEvidenceWriter,
  type BorderDifferenceInput,
  type BorderEvidenceWriter,
  type BorderTrialRecord
} from './border-evidence';
import {openBorderProbe, type BorderProbeOpener} from './border-probe';
import {
  openBorderBackendMonitor,
  type BorderBackend,
  type BorderBackendMonitor,
  type BorderBackendTransition
} from './border-backend-monitor';
import type {BorderObservation} from './border-reader';
import {borderTrace, variations, type BorderTraceStep, type BorderTrial} from './border-trace';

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
  requested?: string;
  ports?: BorderRunPorts;
}>;

const defaultPorts: BorderRunPorts = {evidence: fileBorderEvidenceWriter, logger: console};

/** Example: classifyBackend({contexts: 0, domRows: 1, canvases: 1}) returns DOM. */
export function classifyBackend({
  contexts,
  domRows,
  canvases
}: Readonly<{contexts: number; domRows: number; canvases: number}>): BorderBackend | null {
  if (contexts > 0) return 'WebGL';
  if (domRows > 0) return 'DOM';
  if (canvases > 0) return 'Canvas';
  return null;
}

function rendererTransitionError(
  requested: string | undefined,
  transitions: readonly BorderBackendTransition[]
): Error {
  const expectation = requested ? `requested ${requested} renderer` : 'selected renderer';
  return new Error(`The ${expectation} changed during the delayed-wrap run: ${JSON.stringify(transitions)}`);
}

async function assertRendererStable({
  monitor,
  requested
}: Readonly<{monitor: BorderBackendMonitor; requested?: string}>): Promise<void> {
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

async function checkTrial({
  page,
  destination,
  backend,
  monitor,
  requested,
  trial,
  ports
}: Readonly<{
  page: Page;
  destination: string;
  backend: BorderBackend;
  monitor: BorderBackendMonitor;
  requested?: string;
  trial: BorderTrial;
  ports: BorderRunPorts;
}>): Promise<BorderTrialRecord> {
  const trace = borderTrace(trial);
  const probe = await (ports.openProbe ?? openBorderProbe)(page, trial);
  let record: BorderTrialRecord | undefined;
  let traceFailed = false;
  let traceError: unknown;
  try {
    const observations: BorderObservation[] = [];
    for (const [index, step] of trace.entries()) {
      const checkpoint = await checkCheckpoint({
        page,
        trial,
        step,
        index,
        trace,
        observations,
        destination,
        backend,
        monitor,
        requested,
        probe,
        ports
      });
      observations.push(checkpoint.observation);
      record = checkpoint.record;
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

async function checkCheckpoint({
  page,
  trial,
  step,
  index,
  trace,
  observations,
  destination,
  backend,
  monitor,
  requested,
  probe,
  ports
}: Readonly<{
  page: Page;
  trial: BorderTrial;
  step: BorderTraceStep;
  index: number;
  trace: readonly BorderTraceStep[];
  observations: readonly BorderObservation[];
  destination: string;
  backend: BorderBackend;
  monitor: BorderBackendMonitor;
  requested?: string;
  probe: Awaited<ReturnType<BorderProbeOpener>>;
  ports: BorderRunPorts;
}>): Promise<Readonly<{observation: BorderObservation; record: BorderTrialRecord}>> {
  await assertRendererStable({monitor, requested});
  const observation = await probe.step(step.input);
  const prefix = trace.slice(0, index + 1);
  const observed = [...observations, observation];
  const record = {trial, trace: prefix, observed};
  let comparison = compareTrial(prefix, observed);
  // Keep the observed checkpoint even when a context change invalidates the run.
  const transitions = await monitor.transitions();
  if (transitions.length > 0) {
    const failure = rendererTransitionError(requested, transitions);
    if (comparison.passed) throw failure;
    const error = new AggregateError([comparison.error, failure], `${comparison.error.message}. ${failure.message}`);
    comparison = {...comparison, error};
  }
  await retainTrialFailure({comparison, input: {destination, backend, page, record}, ports});
  return {observation, record};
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
  requested?: string;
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
  requested?: string;
  passes: number;
  ports: BorderRunPorts;
}>): Promise<BorderTrialRecord[]> {
  let trials: BorderTrialRecord[] | undefined;
  let runError: unknown;
  let runFailed = false;
  try {
    if (requested) assert.equal(backend.toLowerCase(), requested);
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

/** Example: runBorder(page, folder, 1, 'webgl') records 32 trials for the requested backend. */
export function runBorder(page: Page, destination: string, passes: number, requested?: string): Promise<void> {
  return runBorderWithPorts({page, destination, passes, requested});
}

/** Example: runBorderWithPorts(request) writes evidence through the supplied ports. */
export async function runBorderWithPorts({
  page,
  destination,
  passes,
  requested,
  ports = defaultPorts
}: BorderRunRequest): Promise<void> {
  const monitor = await (ports.openBackendMonitor ?? openBorderBackendMonitor)(page);
  const backend = monitor.backend;
  const trials = await collectStableTrials({page, destination, backend, monitor, requested, passes, ports});
  await ports.evidence.report({destination, backend, passes, trials});
  ports.logger.log(backend, passes, trials.length);
}
