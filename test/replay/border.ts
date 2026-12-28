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
import {resetAndWriteBorderTrace} from './border-probe';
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
  steps: readonly BorderTraceStep[]
) => Promise<BorderObservation[]>;
export type BorderBackendDetector = (page: Page) => Promise<BorderBackend>;
export type BorderRunPorts = Readonly<{
  evidence: BorderEvidenceWriter;
  logger: BorderLogger;
  observe?: BorderTraceObserver;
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
  const observe = ports.observe ?? resetAndWriteBorderTrace;
  for (let index = 0; index < trace.length; index += 1) {
    const prefix = trace.slice(0, index + 1);
    const observed = await observe(page, trial, prefix);
    const record = {trial, trace: prefix, observed};
    const comparison = compareTrial(prefix, observed);
    await retainTrialFailure({comparison, input: {destination, backend, page, record}, ports});
    if (index === trace.length - 1) return record;
  }
  throw new Error('Delayed-wrap trace contained no checkpoints');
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
