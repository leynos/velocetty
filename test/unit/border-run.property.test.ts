/** @file Generate checkpoint and renderer-transition orderings through the run ports. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {runBorderWithPorts, type BorderRunPorts} from '../replay/border';
import type {BorderBackendMonitor, BorderBackendTransition} from '../replay/border-backend-monitor';
import type {BorderTrialRecord} from '../replay/border-evidence';
import {borderTrace, variations, type BorderTraceStep, type BorderTrial} from '../replay/border-trace';

type ObservationOrder = 'transition-first' | 'mismatch-first';
type GeneratedRun = {
  targetTrial: BorderTrial;
  targetCheckpoint: number;
  targetStep: BorderTraceStep;
  order: ObservationOrder;
  trialMatrixIndex: number;
  trialNumber: number;
  transitions: readonly BorderBackendTransition[];
  retained: BorderTrialRecord | undefined;
  reports: number;
};

const trialMatrix = [...variations()];
const transition = {kind: 'backend', from: 'Canvas', to: 'DOM'} as const;

function fakePage(): Page {
  // SAFETY: runBorderWithPorts passes this handle only to the injected fake ports.
  return {} as Page;
}

function recordTransition(scenario: GeneratedRun): void {
  scenario.transitions = [...scenario.transitions, transition];
}

function observeCheckpoint(step: BorderTraceStep, scenario: GeneratedRun, isTarget: boolean) {
  if (!isTarget) return step.expected;
  if (scenario.order === 'transition-first') recordTransition(scenario);
  const observed = {...step.expected, base: step.expected.base + 1};
  if (scenario.order === 'mismatch-first') recordTransition(scenario);
  return observed;
}

function createProbe(scenario: GeneratedRun, trial: BorderTrial) {
  const currentTrial = scenario.trialNumber;
  scenario.trialNumber += 1;
  const trace = borderTrace(trial);
  let stepIndex = 0;
  return {
    step: async (input: string) => {
      const step = trace[stepIndex];
      expect(input).toBe(step.input);
      const isTarget = currentTrial === scenario.trialMatrixIndex && stepIndex === scenario.targetCheckpoint;
      stepIndex += 1;
      return observeCheckpoint(step, scenario, isTarget);
    },
    close: async () => {}
  };
}

function createPorts(scenario: GeneratedRun): BorderRunPorts {
  const monitor: BorderBackendMonitor = {
    backend: 'Canvas',
    transitions: async () => scenario.transitions,
    close: async () => scenario.transitions
  };
  return {
    evidence: {
      difference: async ({record}) => {
        scenario.retained = record;
      },
      report: async () => {
        scenario.reports += 1;
      }
    },
    logger: {log: () => {}, warn: () => {}},
    openBackendMonitor: async () => monitor,
    openProbe: async (_page, trial) => createProbe(scenario, trial)
  };
}

async function captureError(run: () => Promise<void>): Promise<AggregateError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AggregateError) return error;
    throw error;
  }
  throw new Error('Generated renderer transition and mismatch should fail the run');
}

function assertFailure(error: AggregateError, scenario: GeneratedRun): void {
  expect(error.errors).toHaveLength(2);
  expect(error.errors.some((cause) => cause instanceof Error && cause.message.includes('Expected values'))).toBe(true);
  expect(
    error.errors.some(
      (cause) => cause instanceof Error && cause.message.includes('changed during the delayed-wrap run')
    )
  ).toBe(true);
  expect(scenario.retained?.trial).toEqual(scenario.targetTrial);
  expect(scenario.retained?.trace).toHaveLength(scenario.targetCheckpoint + 1);
  expect(scenario.retained?.observed).toHaveLength(scenario.targetCheckpoint + 1);
  expect(scenario.retained?.observed.at(-1)?.base).toBe(scenario.targetStep.expected.base + 1);
  expect(scenario.reports).toBe(0);
}

test('generated mismatch and renderer-transition orderings retain the failing prefix', async () => {
  const scenarioInput = fc.record({
    trialIndex: fc.integer({min: 0, max: trialMatrix.length - 1}),
    checkpointSelector: fc.integer({min: 0, max: 31}),
    order: fc.constantFrom<ObservationOrder>('transition-first', 'mismatch-first')
  });
  await fc.assert(
    fc.asyncProperty(scenarioInput, async ({trialIndex, checkpointSelector, order}) => {
      const targetTrial = trialMatrix[trialIndex];
      const targetTrace = borderTrace(targetTrial);
      const targetCheckpoint = checkpointSelector % targetTrace.length;
      const targetStep = targetTrace[targetCheckpoint];
      const scenario: GeneratedRun = {
        targetTrial,
        targetCheckpoint,
        targetStep,
        order,
        trialMatrixIndex: trialIndex,
        trialNumber: 0,
        transitions: [],
        retained: undefined,
        reports: 0
      };
      const ports = createPorts(scenario);
      const error = await captureError(() =>
        runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, ports})
      );
      assertFailure(error, scenario);
    }),
    {numRuns: fastCheckRunCount(), seed: 408_403}
  );
});
