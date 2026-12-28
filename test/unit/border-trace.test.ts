/**
 * @file Unit-test the delayed-wrap trace oracle from ../replay/border-trace.
 * The suite checks every geometry, region, wrap and action combination and
 * verifies the assertion and evidence boundaries used by the runner.
 */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {Page} from 'playwright';
import {classifyBackend, retainTrialFailure, runBorderWithPorts, type BorderRunPorts} from '../replay/border';
import {replayBackendSettings} from '../replay/backend-settings';
import {compareTrial} from '../replay/border-comparison';
import {readBorderObservation, type BorderObservation, type BorderRawObservation} from '../replay/border-reader';
import type {BorderTraceStep, BorderTrial} from '../replay/border-trace';
import {borderTrace, variations} from '../replay/border-trace';
import {capturePresentedDifference, type BorderTrialRecord} from '../replay/border-evidence';

const actionInputs = {print: 'x', return: '\r', left: '\x1B[D', erase: '\x1B[K'} as const;
type ExpectedStage = 'margin' | 'action' | 'followup';
type RowText = Readonly<{width: number; column: number; text: string}>;
type CellEdit = Readonly<{row: string; column: number; value: string}>;
type CheckpointRequest = Readonly<{trial: BorderTrial; stage: ExpectedStage}>;
type ViewportRequest = CheckpointRequest & Readonly<{wraps: boolean}>;
type ObservationEdit = Readonly<{
  observed: readonly BorderObservation[];
  checkpoint: number;
  update: (current: BorderObservation) => BorderObservation;
}>;

function textRow({width, column, text}: RowText): string {
  return `${' '.repeat(column)}${text}${' '.repeat(width - column - text.length)}`;
}

function replaceCell({row, column, value}: CellEdit): string {
  return `${row.slice(0, column)}${value}${row.slice(column + 1)}`;
}

function initialViewport(trial: BorderTrial): string[] {
  const viewport = Array.from({length: trial.rows}, () => ' '.repeat(trial.cols));
  const bottom = trial.region ? trial.rows - 1 : trial.rows;
  if (trial.region) {
    viewport[0] = textRow({width: trial.cols, column: 0, text: 'TOP'});
    viewport[trial.rows - 1] = textRow({width: trial.cols, column: 0, text: 'END'});
  }
  viewport[bottom - 2] = textRow({width: trial.cols, column: 0, text: 'M'});
  viewport[bottom - 1] = textRow({width: trial.cols, column: trial.cols - 1, text: 'X'});
  return viewport;
}

function writeWrappedViewport(trial: BorderTrial, viewport: string[]): string[] {
  if (!trial.region) return [...viewport.slice(1), textRow({width: trial.cols, column: 0, text: 'x'})];
  const bottom = trial.rows - 2;
  for (let row = 1; row < bottom; row += 1) viewport[row] = viewport[row + 1] ?? '';
  viewport[bottom] = textRow({width: trial.cols, column: 0, text: 'x'});
  return viewport;
}

function writeNonWrappedViewport(trial: BorderTrial, viewport: string[]): string[] {
  const columns = {return: 0, left: trial.cols - 2, erase: trial.cols - 1, print: trial.cols - 1};
  const cursorRow = trial.region ? trial.rows - 2 : trial.rows - 1;
  viewport[cursorRow] = replaceCell({row: viewport[cursorRow] ?? '', column: columns[trial.action], value: 'x'});
  return viewport;
}

function expectedViewport({trial, stage, wraps}: ViewportRequest): string[] {
  const writes = stage === 'followup' || (stage === 'action' && trial.action === 'print');
  const viewport = initialViewport(trial);
  if (wraps) return writeWrappedViewport(trial, viewport);
  if (!writes) return viewport;
  return writeNonWrappedViewport(trial, viewport);
}

function expectedCursorX({trial, stage, wraps}: ViewportRequest): number {
  if (stage === 'margin') return trial.cols;
  if (wraps) return 1;
  const actionColumns = {print: trial.cols, return: 0, left: trial.cols - 2, erase: trial.cols};
  const followupColumns = {print: trial.cols, return: 1, left: trial.cols - 1, erase: trial.cols};
  return stage === 'followup' ? followupColumns[trial.action] : actionColumns[trial.action];
}

function expectedWraps({trial, stage}: CheckpointRequest): boolean {
  if (!trial.wrap || stage === 'margin') return false;
  if (trial.action === 'print') return true;
  return trial.action === 'erase' && stage === 'followup';
}

function expectedGuards(trial: BorderTrial, viewport: readonly string[]): string[] {
  if (!trial.region) return [];
  return [(viewport[0] ?? '').trimEnd(), (viewport.at(-1) ?? '').trimEnd()];
}

function expectedCheckpoint(request: CheckpointRequest) {
  const {trial} = request;
  const wraps = expectedWraps(request);
  const viewport = expectedViewport({...request, wraps});
  const scrollback = wraps && !trial.region ? [' '.repeat(trial.cols)] : [];
  const marker = viewport.findIndex((line) => line.includes('M'));
  return {
    x: expectedCursorX({...request, wraps}),
    y: (trial.region ? trial.rows - 1 : trial.rows) - 1,
    wrapped: wraps,
    wraparoundMode: trial.wrap,
    base: scrollback.length,
    marker,
    guards: expectedGuards(trial, viewport),
    viewport,
    scrollback
  };
}

function expectedTrace(trial: BorderTrial): readonly BorderTraceStep[] {
  const bottom = trial.region ? trial.rows - 1 : trial.rows;
  const guardSetup = trial.region ? `\x1B[1;1HTOP\x1B[${trial.rows};1HEND\x1B[2;${bottom}r` : '';
  const marginInput = `${guardSetup}\x1B[?7${trial.wrap ? 'h' : 'l'}\x1B[${bottom - 1};1HM\x1B[${bottom};${trial.cols}HX`;
  const margin: BorderTraceStep = {
    name: 'margin',
    input: marginInput,
    expected: expectedCheckpoint({trial, stage: 'margin'})
  };
  const action: BorderTraceStep = {
    name: trial.action,
    input: actionInputs[trial.action],
    expected: expectedCheckpoint({trial, stage: 'action'})
  };
  if (trial.action === 'print') return [margin, action];
  return [margin, action, {name: 'followup', input: 'x', expected: expectedCheckpoint({trial, stage: 'followup'})}];
}

function mutateObservation({observed, checkpoint, update}: ObservationEdit): BorderObservation[] {
  const mutated = [...observed];
  const current = mutated.at(checkpoint);
  if (!current) throw new Error(`Missing checkpoint ${checkpoint}`);
  mutated[checkpoint] = update(current);
  return mutated;
}

function fakePage(): Page {
  // SAFETY: tests inject backend and observation ports, and evidence never reads this page.
  return {} as Page;
}

test('borderTrace matches exact viewport and wrap checkpoints across all 32 trials', () => {
  const trials = [...variations()];
  expect(trials).toHaveLength(32);
  for (const trial of trials) expect(borderTrace(trial)).toEqual(expectedTrace(trial));
});

test('compareTrial rejects cursor, content, scrollback and DECAWM mutations', () => {
  const trial = {cols: 80, rows: 24, region: false, wrap: true, action: 'print'} as const;
  const trace = borderTrace(trial);
  const observed = trace.map(({expected}) => expected);
  expect(compareTrial(trace, observed)).toEqual({passed: true});

  const prematureScroll = mutateObservation({observed, checkpoint: 0, update: (margin) => ({...margin, base: 1})});
  const changedViewport = mutateObservation({
    observed,
    checkpoint: 0,
    update: (margin) => {
      const viewport = [...margin.viewport];
      viewport[10] = replaceCell({row: viewport[10] ?? '', column: 19, value: 'Q'});
      return {...margin, viewport};
    }
  });
  const changedScrollback = mutateObservation({
    observed,
    checkpoint: 1,
    update: (wrapped) => ({
      ...wrapped,
      scrollback: [replaceCell({row: wrapped.scrollback[0] ?? '', column: 0, value: 'Q'})]
    })
  });
  const changedMode = mutateObservation({
    observed,
    checkpoint: 0,
    update: (margin) => ({...margin, wraparoundMode: false})
  });

  expect(compareTrial(trace, prematureScroll).passed).toBe(false);
  expect(compareTrial(trace, changedViewport).passed).toBe(false);
  expect(compareTrial(trace, changedScrollback).passed).toBe(false);
  expect(compareTrial(trace, changedMode).passed).toBe(false);
});

test('readBorderObservation preserves viewport, scrollback and wraparound mode', () => {
  const raw: BorderRawObservation = {
    cursorX: 81,
    cursorY: 23,
    base: 1,
    wrapped: true,
    wraparoundMode: false,
    viewport: ['TOP   ', 'M     ', undefined, 'END   '],
    scrollback: ['      '],
    region: true
  };

  expect(readBorderObservation(raw)).toEqual({
    x: 81,
    y: 23,
    wrapped: true,
    wraparoundMode: false,
    base: 1,
    marker: 1,
    guards: ['TOP', 'END'],
    viewport: raw.viewport,
    scrollback: raw.scrollback
  });
});

test('runBorderWithPorts captures a failed checkpoint before observing the next input', async () => {
  const observedStepNames: string[] = [];
  let retained: BorderTrialRecord | undefined;
  let reportCalled = false;
  let finishCalled = false;
  const ports: BorderRunPorts = {
    evidence: {
      difference: async ({record}) => {
        retained = record;
      },
      report: async () => {
        reportCalled = true;
      }
    },
    logger: {log: () => {}, warn: () => {}},
    detectBackend: async () => 'DOM',
    observe: async (_page, _trial, step) => {
      observedStepNames.push(step.name);
      return {...step.expected, base: step.expected.base + 1};
    },
    finish: async () => {
      finishCalled = true;
    }
  };

  await expect(
    runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, requested: 'dom', ports})
  ).rejects.toThrow();
  expect(observedStepNames).toEqual(['margin']);
  expect(retained?.trace.map(({name}) => name)).toEqual(['margin']);
  expect(retained?.observed).toHaveLength(1);
  expect(reportCalled).toBe(false);
  expect(finishCalled).toBe(true);
});

test('runBorderWithPorts never replays a passing margin before later checkpoints', async () => {
  const marginReads = new Map<string, number>();
  let reportedTrials = 0;
  const ports: BorderRunPorts = {
    evidence: {
      difference: async () => {},
      report: async ({trials}) => {
        reportedTrials = trials.length;
      }
    },
    logger: {log: () => {}, warn: () => {}},
    detectBackend: async () => 'DOM',
    observe: async (_page, trial, step) => {
      if (step.name !== 'margin') return step.expected;
      const key = JSON.stringify(trial);
      const readCount = (marginReads.get(key) ?? 0) + 1;
      marginReads.set(key, readCount);
      // Model the intermittent longer-prefix failure from the review: a second
      // margin observation would now be wrong even though the first one passed.
      return readCount === 1 ? step.expected : {...step.expected, base: step.expected.base + 1};
    }
  };

  await runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, ports});

  expect([...marginReads.values()]).toHaveLength(32);
  expect([...marginReads.values()].every((readCount) => readCount === 1)).toBe(true);
  expect(reportedTrials).toBe(32);
});

test('runBorderWithPorts rejects a requested backend that differs from the mounted renderer', async () => {
  let observationStarted = false;
  const ports: BorderRunPorts = {
    evidence: {difference: async () => {}, report: async () => {}},
    logger: {log: () => {}, warn: () => {}},
    detectBackend: async () => 'DOM',
    observe: async () => {
      observationStarted = true;
      throw new Error('Backend mismatch should stop before observation');
    }
  };

  await expect(
    runBorderWithPorts({page: fakePage(), destination: '/unused', passes: 1, requested: 'webgl', ports})
  ).rejects.toThrow();
  expect(observationStarted).toBe(false);
});

test('backend classification keeps WebGL, DOM and Canvas precedence explicit', () => {
  expect(classifyBackend({contexts: 1, domRows: 1, canvases: 1})).toBe('WebGL');
  expect(classifyBackend({contexts: 0, domRows: 1, canvases: 1})).toBe('DOM');
  expect(classifyBackend({contexts: 0, domRows: 0, canvases: 1})).toBe('Canvas');
  expect(classifyBackend({contexts: 0, domRows: 0, canvases: 0})).toBeNull();
});

test('replay backend settings keep seed renderer and Chromium arguments aligned', () => {
  expect(replayBackendSettings('canvas')).toEqual({chromiumArgs: ['--use-angle=swiftshader'], webGLRenderer: false});
  expect(replayBackendSettings('dom')).toEqual({chromiumArgs: ['--disable-gpu'], webGLRenderer: false});
  expect(replayBackendSettings('webgl')).toEqual({chromiumArgs: ['--use-angle=swiftshader'], webGLRenderer: true});
});

test('failed evidence recording cannot replace the original comparison error', async () => {
  const trace = borderTrace({cols: 80, rows: 24, region: false, wrap: true, action: 'print'});
  const observed = mutateObservation({
    observed: trace.map(({expected}) => expected),
    checkpoint: 0,
    update: (margin) => ({...margin, base: 1})
  });
  const comparison = compareTrial(trace, observed);
  if (comparison.passed) throw new Error('Expected the premature scroll to fail comparison');

  let warningCalled = false;
  const ports: BorderRunPorts = {
    evidence: {
      difference: async () => {
        throw new Error('evidence disk full');
      },
      report: async () => {}
    },
    logger: {
      log: () => {},
      warn: () => {
        warningCalled = true;
        throw new Error('logger unavailable');
      }
    }
  };
  const original = comparison.error;
  await expect(
    retainTrialFailure({
      comparison,
      input: {
        destination: '/unused',
        backend: 'Canvas',
        page: fakePage(),
        record: {
          trial: {cols: 80, rows: 24, region: false, wrap: true, action: 'print'},
          trace,
          observed
        }
      },
      ports
    })
  ).rejects.toBe(original);
  expect(warningCalled).toBe(true);
});

test('a failure screenshot waits for bounded presentation before the trace can advance', async () => {
  const events: string[] = [];
  const ready = Promise.withResolvers<void>();
  const page = {
    waitForFunction: async (_fn: unknown, _arg: unknown, options: {timeout: number}) => {
      events.push(`paint:${options.timeout}`);
      await ready.promise;
      return {
        dispose: async () => {
          events.push('dispose');
        }
      };
    },
    screenshot: async () => {
      events.push('capture');
      return Buffer.alloc(0);
    }
  };
  // SAFETY: the double models only the two browser operations used during failure capture.
  const pending = capturePresentedDifference(z.custom<Page>((value) => value === page).parse(page), '/unused');
  expect(events).toEqual(['paint:2000']);
  ready.resolve();
  await pending;
  expect(events).toEqual(['paint:2000', 'dispose', 'capture']);
});
