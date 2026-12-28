/**
 * @file Run delayed-wrap trials at the last viewport and scrolling-region cells.
 * The runner compares cursor, wrap, scroll and guard rows with the trace oracle,
 * retaining failure evidence through injected ports. replay-passes.ts invokes it.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {liveContexts} from './contexts';
import {compareTrial, type TrialComparison} from './border-comparison';
import {
  fileBorderEvidenceWriter,
  type BorderDifferenceInput,
  type BorderEvidenceWriter,
  type BorderTrialRecord
} from './border-evidence';
import {finishBorderTrace, observeBorderStep} from './border-probe';
import type {BorderObservation} from './border-reader';
import {borderTrace, variations, type BorderTraceStep, type BorderTrial} from './border-trace';

export {borderTrace, variations} from './border-trace';
export type {BorderAction, BorderCheckpoint, BorderTraceStep, BorderTrial} from './border-trace';
export {compareTrial} from './border-comparison';

export type BorderBackend = 'WebGL' | 'DOM' | 'Canvas';
export type BorderLogger = Pick<Console, 'log' | 'warn'>;
export type BorderTraceObserver = (
  page: Page,
  trial: BorderTrial,
  step: BorderTraceStep,
  isFirst: boolean
) => Promise<BorderObservation>;
export type BorderTraceFinisher = (page: Page) => Promise<void>;
export type BorderBackendDetector = (page: Page) => Promise<BorderBackend>;
export type BorderRunPorts = Readonly<{
  evidence: BorderEvidenceWriter;
  logger: BorderLogger;
  observe?: BorderTraceObserver;
  finish?: BorderTraceFinisher;
  detectBackend?: BorderBackendDetector;
}>;
export type BorderRunRequest = Readonly<{
  page: Page;
  destination: string;
  passes: number;
  requested?: string;
  ports?: BorderRunPorts;
}>;

const defaultPorts: BorderRunPorts = {evidence: fileBorderEvidenceWriter, logger: console};
const noTraceFinish: BorderTraceFinisher = async () => {};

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

async function detectBackend(page: Page): Promise<BorderBackend> {
  const contexts = await liveContexts(page);
  const webgl = classifyBackend({contexts, domRows: 0, canvases: 0});
  if (webgl) return webgl;
  const domRows = await page.locator('.xterm-rows').count();
  const dom = classifyBackend({contexts, domRows, canvases: 0});
  if (dom) return dom;
  const canvases = await page.locator('.xterm-screen canvas').count();
  const backend = classifyBackend({contexts, domRows, canvases});
  assert.ok(backend, 'No terminal renderer mounted');
  return backend;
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
  trial,
  ports
}: Readonly<{
  page: Page;
  destination: string;
  backend: BorderBackend;
  trial: BorderTrial;
  ports: BorderRunPorts;
}>): Promise<BorderTrialRecord> {
  const trace = borderTrace(trial);
  const observe = ports.observe ?? observeBorderStep;
  const finish = ports.finish ?? (ports.observe ? noTraceFinish : finishBorderTrace);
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
        observe,
        ports
      });
      observations.push(checkpoint.observation);
      record = checkpoint.record;
    }
  } catch (error) {
    traceFailed = true;
    traceError = error;
  }

  await finishTrace({page, finish, traceFailed, traceError});
  if (!record) throw new Error('Delayed-wrap trace contained no checkpoints');
  return record;
}

async function finishTrace({
  page,
  finish,
  traceFailed,
  traceError
}: Readonly<{
  page: Page;
  finish: BorderTraceFinisher;
  traceFailed: boolean;
  traceError: unknown;
}>): Promise<void> {
  try {
    await finish(page);
  } catch (finishError) {
    // Evidence captures the failing state before cleanup; keep its assertion as the failure.
    if (!traceFailed) throw finishError;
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
  observe,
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
  observe: BorderTraceObserver;
  ports: BorderRunPorts;
}>): Promise<Readonly<{observation: BorderObservation; record: BorderTrialRecord}>> {
  const observation = await observe(page, trial, step, index === 0);
  const prefix = trace.slice(0, index + 1);
  const observed = [...observations, observation];
  const record = {trial, trace: prefix, observed};
  const comparison = compareTrial(prefix, observed);
  await retainTrialFailure({comparison, input: {destination, backend, page, record}, ports});
  return {observation, record};
}

async function collectBorderTrials({
  page,
  destination,
  backend,
  passes,
  ports
}: Readonly<{
  page: Page;
  destination: string;
  backend: BorderBackend;
  passes: number;
  ports: BorderRunPorts;
}>): Promise<BorderTrialRecord[]> {
  const firstPass: BorderTrialRecord[] = [];
  for (let pass = 0; pass < passes; pass += 1) {
    for (const trial of variations()) {
      const record = await checkTrial({page, destination, backend, trial, ports});
      if (pass === 0) firstPass.push(record);
    }
  }
  return firstPass;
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
  const backend = await (ports.detectBackend ?? detectBackend)(page);
  if (requested) assert.equal(backend.toLowerCase(), requested);
  const trials = await collectBorderTrials({page, destination, backend, passes, ports});
  await ports.evidence.report({destination, backend, passes, trials});
  ports.logger.log(backend, passes, trials.length);
}
