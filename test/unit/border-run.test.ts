/** @file Check probe ordering, cleanup and failure precedence in delayed-wrap runs. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {runBorderWithPorts, type BorderRunPorts} from '../replay/border';
import type {BorderBackendMonitor, BorderBackendTransition} from '../replay/border-backend-monitor';
import {borderTrace} from '../replay/border-trace';
import type {BorderTraceStep, BorderTrial} from '../replay/border-trace';

function fakePage(): Page {
  // SAFETY: the injected monitor and probe factory never read this page double.
  return {} as Page;
}

function fakeMonitor(
  backend: BorderBackendMonitor['backend'] = 'DOM',
  readTransitions: () => readonly BorderBackendTransition[] = () => []
): BorderBackendMonitor {
  return {
    backend,
    transitions: async () => readTransitions(),
    close: async () => readTransitions()
  };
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
    openBackendMonitor: async () => fakeMonitor(),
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
    openBackendMonitor: async () => fakeMonitor(),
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
    openBackendMonitor: async () => fakeMonitor(),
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
    openBackendMonitor: async () => fakeMonitor(),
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

test('repeats every trial while reporting only first-pass observations', async () => {
  let opened = 0;
  let closed = 0;
  let reportedObservations: readonly object[] = [];
  const firstPassObservations: object[] = [];
  const ports: BorderRunPorts = {
    evidence: {
      difference: async () => {
        throw new Error('Passing trials must not retain difference evidence');
      },
      report: async ({passes, trials}) => {
        expect(passes).toBe(2);
        expect(trials).toHaveLength(32);
        reportedObservations = trials.flatMap(({observed}) => observed);
      }
    },
    logger: {log: () => {}, warn: () => {}},
    openBackendMonitor: async () => fakeMonitor(),
    openProbe: async (_page, trial) => {
      const passIndex = opened;
      opened += 1;
      const readNextStep = nextTraceStep(trial);
      return {
        step: async (input) => {
          const step = readNextStep();
          expect(input).toBe(step.input);
          if (passIndex < 32) firstPassObservations.push(step.expected);
          return step.expected;
        },
        close: async () => {
          closed += 1;
        }
      };
    }
  };

  await runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 2, ports});

  expect(opened).toBe(64);
  expect(closed).toBe(64);
  expect(reportedObservations).toHaveLength(firstPassObservations.length);
  reportedObservations.forEach((observation, index) => expect(observation).toBe(firstPassObservations[index]));
});

test('retains and stops on a failure in a later stress pass', async () => {
  const events: string[] = [];
  let opened = 0;
  let closed = 0;
  let reports = 0;
  const ports: BorderRunPorts = {
    evidence: {
      difference: async ({record}) => {
        events.push(`evidence:${record.trace.at(-1)?.name}`);
      },
      report: async () => {
        reports += 1;
      }
    },
    logger: {log: () => {}, warn: () => {}},
    openBackendMonitor: async () => fakeMonitor(),
    openProbe: async (_page, trial) => {
      const isLaterPass = opened >= 32;
      opened += 1;
      const readNextStep = nextTraceStep(trial);
      let firstStep = true;
      return {
        step: async (input) => {
          const step = readNextStep();
          expect(input).toBe(step.input);
          events.push(`write:${step.name}`);
          if (isLaterPass && firstStep) {
            firstStep = false;
            return {...step.expected, base: step.expected.base + 1};
          }
          return step.expected;
        },
        close: async () => {
          closed += 1;
          events.push('close');
        }
      };
    }
  };

  await expect(runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 2, ports})).rejects.toThrow();

  expect(opened).toBe(33);
  expect(closed).toBe(33);
  expect(reports).toBe(0);
  expect(events.slice(-3)).toEqual(['write:margin', 'evidence:margin', 'close']);
});

test.each([
  'matching',
  'mismatch',
  'closing'
])('records context loss and recovery during %s observation', async (scenario) => {
  const retained: number[] = [];
  const transitions: BorderBackendTransition[] = [
    {kind: 'context-lost', backend: 'WebGL'},
    {kind: 'backend', from: 'WebGL', to: 'Canvas'},
    {kind: 'context-restored', backend: 'WebGL'},
    {kind: 'backend', from: 'Canvas', to: 'WebGL'}
  ];
  let changed = false;
  let steps = 0;
  let closedProbe = 0;
  let closedMonitor = 0;
  let reports = 0;
  const monitor: BorderBackendMonitor = {
    backend: 'WebGL',
    transitions: async () => (changed ? transitions : []),
    close: async () => {
      closedMonitor += 1;
      return transitions;
    }
  };
  const ports: BorderRunPorts = {
    evidence: {
      difference: async ({record}) => {
        retained.push(record.observed.length);
      },
      report: async () => {
        reports += 1;
      }
    },
    logger: {log: () => {}, warn: () => {}},
    openBackendMonitor: async () => monitor,
    openProbe: async (_page, trial) => {
      const readNextStep = nextTraceStep(trial);
      return {
        step: async (input) => {
          const step = readNextStep();
          expect(input).toBe(step.input);
          steps += 1;
          changed = scenario !== 'closing';
          if (scenario === 'mismatch') return {...step.expected, base: step.expected.base + 1};
          return step.expected;
        },
        close: async () => {
          closedProbe += 1;
        }
      };
    }
  };

  await expect(
    runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, requested: 'webgl', ports})
  ).rejects.toThrow(/context-lost.*context-restored/);

  expect(retained).toEqual(scenario === 'mismatch' ? [1] : []);
  if (scenario === 'closing') expect(steps).toBeGreaterThan(32);
  else expect(steps).toBe(1);
  expect(closedProbe).toBe(scenario === 'closing' ? 32 : 1);
  expect(closedMonitor).toBe(1);
  expect(reports).toBe(0);
});
