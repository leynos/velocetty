/** @file Check probe ordering, cleanup and failure precedence in delayed-wrap runs. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {runBorderWithPorts, type BorderRunPorts} from '../replay/border';
import {borderTrace} from '../replay/border-trace';
import type {BorderTraceStep, BorderTrial} from '../replay/border-trace';

function fakePage(): Page {
  // SAFETY: the injected detector and probe factory never read this page double.
  return {} as Page;
}

function nextTraceStep(trial: BorderTrial): () => BorderTraceStep {
  const steps = borderTrace(trial).values();
  return () => {
    const next = steps.next();
    if (next.done) throw new Error('Received an input beyond the trial trace');
    return next.value;
  };
}

test('captures a failing checkpoint before another input and closes once', async () => {
  const events: string[] = [];
  let retainedTrace: readonly string[] = [];
  let closeCount = 0;
  const ports: BorderRunPorts = {
    evidence: {
      difference: async ({record}) => {
        events.push('evidence');
        retainedTrace = record.trace.map(({name}) => name);
      },
      report: async () => {
        throw new Error('A failed trace must not report a passing run');
      }
    },
    logger: {log: () => {}, warn: () => {}},
    detectBackend: async () => 'DOM',
    openProbe: async (_page, trial) => {
      const readNextStep = nextTraceStep(trial);
      return {
        step: async (input) => {
          const step = readNextStep();
          expect(input).toBe(step.input);
          events.push(`write:${step.name}`);
          return {...step.expected, base: step.expected.base + 1};
        },
        close: async () => {
          closeCount += 1;
          events.push('close');
        }
      };
    }
  };

  await expect(
    runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, requested: 'dom', ports})
  ).rejects.toThrow();

  expect(events).toEqual(['write:margin', 'evidence', 'close']);
  expect(retainedTrace).toEqual(['margin']);
  expect(closeCount).toBe(1);
});

test('closes each passing trial probe exactly once', async () => {
  let opened = 0;
  let closed = 0;
  let reportedTrials = 0;
  const ports: BorderRunPorts = {
    evidence: {
      difference: async () => {
        throw new Error('Passing trials must not retain difference evidence');
      },
      report: async ({trials}) => {
        reportedTrials = trials.length;
      }
    },
    logger: {log: () => {}, warn: () => {}},
    detectBackend: async () => 'DOM',
    openProbe: async (_page, trial) => {
      opened += 1;
      const readNextStep = nextTraceStep(trial);
      return {
        step: async (input) => {
          const step = readNextStep();
          expect(input).toBe(step.input);
          return step.expected;
        },
        close: async () => {
          closed += 1;
        }
      };
    }
  };

  await runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, ports});

  expect(opened).toBe(32);
  expect(closed).toBe(opened);
  expect(reportedTrials).toBe(32);
});

test('does not open a probe when the requested renderer differs', async () => {
  let opened = false;
  const ports: BorderRunPorts = {
    evidence: {difference: async () => {}, report: async () => {}},
    logger: {log: () => {}, warn: () => {}},
    detectBackend: async () => 'DOM',
    openProbe: async () => {
      opened = true;
      throw new Error('A renderer mismatch must stop before probe creation');
    }
  };

  await expect(
    runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, requested: 'webgl', ports})
  ).rejects.toThrow();

  expect(opened).toBe(false);
});

test('logs cleanup failure without replacing the failing checkpoint error', async () => {
  const cleanupError = new Error('Probe resize restoration failed');
  let closeCount = 0;
  const warnings: unknown[] = [];
  const ports: BorderRunPorts = {
    evidence: {difference: async () => {}, report: async () => {}},
    logger: {log: () => {}, warn: (_message, error) => warnings.push(error)},
    detectBackend: async () => 'DOM',
    openProbe: async (_page, trial) => {
      const firstStep = borderTrace(trial).at(0);
      if (!firstStep) throw new Error('Expected a delayed-wrap margin checkpoint');
      const observation = {...firstStep.expected, base: firstStep.expected.base + 1};
      return {
        step: async () => observation,
        close: async () => {
          closeCount += 1;
          throw cleanupError;
        }
      };
    }
  };

  await expect(runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, ports})).rejects.toThrow(
    /Expected values to be strictly deep-equal/
  );

  expect(closeCount).toBe(1);
  expect(warnings).toEqual([cleanupError]);
});
