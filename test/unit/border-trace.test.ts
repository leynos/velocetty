/**
 * @file Unit-test the delayed-wrap trace oracle from ../replay/border-trace.
 * The suite checks every geometry, region, wrap and action combination and
 * verifies that premature-scroll states fail the same comparison used by border.ts.
 */
import {expect, test} from 'bun:test';
import {classifyBackend, retainTrialFailure, type BorderRunPorts} from '../replay/border';
import {replayBackendSettings} from '../replay/backend-settings';
import {compareTrial} from '../replay/border-comparison';
import {readBorderObservation, type BorderObservation, type BorderRawObservation} from '../replay/border-reader';
import {
  borderTrace,
  variations,
  type BorderCheckpoint,
  type BorderTraceStep,
  type BorderTrial
} from '../replay/border-trace';

const actionInputs = {print: 'x', return: '\r', left: '\x1B[D', erase: '\x1B[K'} as const;

function expectedTrace(trial: BorderTrial): readonly [BorderTraceStep, BorderTraceStep] {
  const bottomRow = trial.region ? trial.rows - 1 : trial.rows;
  const guardSetup = trial.region ? `\x1B[1;1HTOP\x1B[${trial.rows};1HEND\x1B[2;${bottomRow}r` : '';
  const marginInput = `${guardSetup}\x1B[?7${trial.wrap ? 'h' : 'l'}\x1B[${bottomRow - 1};1HM\x1B[${bottomRow};${trial.cols}HX`;
  const actionScrolls = trial.action === 'print' && trial.wrap;
  const actionColumns = {print: trial.cols, return: 0, left: trial.cols - 2, erase: trial.cols};
  const lastColumn = actionScrolls ? 1 : actionColumns[trial.action];
  const checkpoint = (scrolls: boolean, x: number): BorderCheckpoint => ({
    x,
    y: bottomRow - 1,
    wrapped: scrolls,
    base: scrolls && !trial.region ? 1 : 0,
    marker: bottomRow - 2 - Number(scrolls),
    guards: trial.region ? ['TOP', 'END'] : []
  });

  return [
    {name: 'margin', input: marginInput, expected: checkpoint(false, trial.cols)},
    {name: trial.action, input: actionInputs[trial.action], expected: checkpoint(actionScrolls, lastColumn)}
  ];
}

function mutateObservation(
  observed: readonly BorderObservation[],
  index: number,
  change: (current: BorderObservation) => BorderObservation
) {
  const mutated = [...observed];
  const current = mutated.at(index);
  if (!current) throw new Error(`Missing checkpoint ${index}`);
  mutated[index] = change(current);
  return mutated;
}

test('borderTrace matches xterm margin and action checkpoints across the full variation matrix', () => {
  const trials = [...variations()];
  expect(trials).toHaveLength(32);
  for (const trial of trials) expect(borderTrace(trial)).toEqual(expectedTrace(trial));
});

test('compareTrial accepts correct observations and rejects a premature margin scroll', () => {
  const trial = {cols: 80, rows: 24, region: false, wrap: true, action: 'print'} as const;
  const trace = borderTrace(trial);
  const observed = trace.map(({expected}) => expected);

  expect(compareTrial(trace, observed)).toEqual({passed: true});
  const prematureScroll = mutateObservation(observed, 0, (margin) => ({...margin, base: 1}));
  const rejected = compareTrial(trace, prematureScroll);
  expect(rejected.passed).toBe(false);
  if (!rejected.passed) expect(rejected.error.message).toContain('base');
});

test('compareTrial rejects wrong cursor, marker and scrolling-region guard observations', () => {
  const trial = {cols: 81, rows: 25, region: true, wrap: true, action: 'print'} as const;
  const trace = borderTrace(trial);
  const observed = trace.map(({expected}) => expected);

  expect(
    compareTrial(
      trace,
      mutateObservation(observed, 0, (margin) => ({...margin, x: margin.x - 1}))
    ).passed
  ).toBe(false);
  expect(
    compareTrial(
      trace,
      mutateObservation(observed, 0, (margin) => ({...margin, marker: margin.marker + 1}))
    ).passed
  ).toBe(false);
  expect(
    compareTrial(
      trace,
      mutateObservation(observed, 1, (action) => ({...action, guards: ['TOP', 'BROKEN']}))
    ).passed
  ).toBe(false);
});

test('readBorderObservation maps raw buffer lines into marker and guard state', () => {
  const raw: BorderRawObservation = {
    cursorX: 81,
    cursorY: 23,
    base: 1,
    wrapped: true,
    lines: ['TOP', 'M', 'middle', undefined, 'END'],
    region: true
  };

  expect(readBorderObservation(raw)).toEqual({
    x: 81,
    y: 23,
    wrapped: true,
    base: 1,
    marker: 1,
    guards: ['TOP', 'END']
  });
});

test('backend classification keeps WebGL, DOM and Canvas precedence explicit', () => {
  expect(classifyBackend({contexts: 1, domRows: 1, canvases: 1})).toBe('WebGL');
  expect(classifyBackend({contexts: 0, domRows: 1, canvases: 1})).toBe('DOM');
  expect(classifyBackend({contexts: 0, domRows: 0, canvases: 1})).toBe('Canvas');
  expect(classifyBackend({contexts: 0, domRows: 0, canvases: 0})).toBeNull();
});

test('replay backend settings keep seed renderer and Chromium arguments aligned', () => {
  expect(replayBackendSettings('canvas')).toEqual({
    chromiumArgs: ['--use-angle=swiftshader'],
    webGLRenderer: false
  });
  expect(replayBackendSettings('dom')).toEqual({chromiumArgs: ['--disable-gpu'], webGLRenderer: false});
  expect(replayBackendSettings('webgl')).toEqual({
    chromiumArgs: ['--use-angle=swiftshader'],
    webGLRenderer: true
  });
});

test('failed evidence recording cannot replace the original comparison error', async () => {
  const trace = borderTrace({cols: 80, rows: 24, region: false, wrap: true, action: 'print'});
  const observed = mutateObservation(
    trace.map(({expected}) => expected),
    0,
    (margin) => ({...margin, base: 1})
  );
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
        page: {screenshot: async () => Buffer.alloc(0)},
        record: {trial: {cols: 80, rows: 24, region: false, wrap: true, action: 'print'}, trace, observed}
      },
      ports
    })
  ).rejects.toBe(original);
  expect(warningCalled).toBe(true);
});
