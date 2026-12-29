/**
 * @file Test recovery-policy.ts and recovery-exit-policy.ts without a browser or PTY.
 * Synthetic observations exercise invalid timing and stale images that a live
 * abandoned-update.ts replay cannot produce reliably on demand.
 */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {checkExitTiming, checkSurvivor} from '../replay/recovery-exit-policy';
import {
  checkBoundary,
  checkTimedBoundary,
  matchesPtyState,
  checkProgress,
  checkFrames,
  recoveryTrace
} from '../replay/recovery-policy';
const valid = {before: true, after: false, next: true, closed: false};
test('accept a single release followed by a new synchronized update', () => {
  checkBoundary(valid);
  checkProgress('first', 'last', 'last');
});
for (const field of ['before', 'after', 'next', 'closed'] as const) {
  test(`reject incorrect timer state at ${field}`, () => {
    expect(() => checkBoundary({...valid, [field]: !valid[field]})).toThrow();
  });
}
test('reject a hidden or stale intermediate image', () => {
  expect(() => checkProgress('first', 'first', 'last')).toThrow();
  expect(() => checkProgress('first', 'last', 'first')).toThrow();
});
test('pin both the omitted and late terminator schedules', () => {
  const traces = [recoveryTrace(false), recoveryTrace(true)];
  expect(createHash('sha256').update(JSON.stringify(traces)).digest('hex')).toBe(
    '3094e9161901e11e62da514374bad9a03aee4e7bcc64f043e9bd88be0f509d63'
  );
  expect(traces[0].release).toBe('');
  expect(traces[1].release).toBe('\x1B[?2026l');
});
test('reject stale next-frame pixels even after visible timeout recovery', () => {
  const before = {text: 'BEFORE', hash: 'a'};
  const recovered = {text: 'RECOVER', hash: 'b'};
  const next = {text: 'NEXT', hash: 'c'};
  const frames = {before, recovered, reference: recovered, next, final: next};
  checkFrames(frames);
  expect(() => checkFrames({...frames, next: {...next, hash: 'b'}})).toThrow('Missing visible recovery');
  expect(() => checkFrames({...frames, recovered: {...recovered, text: 'OLD'}})).toThrow('Unexpected parser state');
});

const hiddenSample = {
  ...valid,
  activeBefore: false,
  activeAfter: false,
  activeNext: false,
  activeCancelled: false,
  beforeElapsed: 999,
  afterElapsed: 1001,
  cancelledClosed: true,
  cancelledElapsed: 1100,
  nextElapsed: 800
};
for (const hidden of [true, false]) {
  const sample = {
    ...hiddenSample,
    activeBefore: !hidden,
    activeAfter: !hidden,
    activeCancelled: !hidden,
    activeNext: !hidden
  };
  test(`accept complete timing evidence when hidden is ${hidden}`, () => {
    checkTimedBoundary(sample, hidden);
  });
  for (const key of ['activeBefore', 'activeAfter', 'activeCancelled', 'activeNext'] as const) {
    test(`reject wrong tab at ${key} when hidden is ${hidden}`, () => {
      expect(() => checkTimedBoundary({...sample, [key]: hidden}, hidden)).toThrow('Wrong tab');
    });
  }
}
for (const patch of [
  {beforeElapsed: 998},
  {afterElapsed: 1000},
  {cancelledClosed: false},
  {cancelledElapsed: 1000},
  {nextElapsed: 1000},
  {nextElapsed: 0},
  {next: false}
]) {
  test(`reject incomplete hidden timing evidence ${JSON.stringify(patch)}`, () => {
    expect(() => checkTimedBoundary({...hiddenSample, ...patch}, true)).toThrow();
  });
}
for (const text of ['EXIT', 'SURVIVOR']) {
  test(`require an armed active PTY with the parsed ${text} marker`, () => {
    const state = {active: true, armed: true, text};
    expect(matchesPtyState(state, text, true)).toBe(true);
    for (const patch of [{active: false}, {armed: false}, {text: 'arm-exit'}, {text: null}]) {
      expect(matchesPtyState({...state, ...patch}, text, true)).toBe(false);
    }
    expect(matchesPtyState(state, text, false)).toBe(false);
  });
}

const exitTiming = {
  originalDetached: true,
  remainingPanes: 1,
  remainingTabs: 1,
  origin: 50,
  observedAt: 1049,
  elapsed: 999
};

test('require real teardown strictly before the first buffered refresh deadline', () => {
  checkExitTiming(exitTiming);
  for (const elapsed of [-1, 1000, 1001, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => checkExitTiming({...exitTiming, elapsed, observedAt: exitTiming.origin + elapsed})).toThrow(
      'Exit not proven'
    );
  }
  expect(() => checkExitTiming({...exitTiming, origin: null})).toThrow('Missing first buffered refresh');
  expect(() => checkExitTiming({...exitTiming, elapsed: null})).toThrow('Missing first buffered refresh');
  expect(() => checkExitTiming({...exitTiming, observedAt: 1100})).toThrow('Inconsistent exit clock');
  expect(() => checkExitTiming({...exitTiming, originalDetached: false})).toThrow('Exiting terminal still attached');
  expect(() => checkExitTiming({...exitTiming, remainingPanes: 2})).toThrow('Expected one surviving pane');
  expect(() => checkExitTiming({...exitTiming, remainingTabs: 2})).toThrow('Exiting tab still attached');
});

test('moving the first refresh never changes the one-second exit budget', () => {
  const times = fc.integer({min: 0, max: 100_000});
  const intervals = fc.integer({min: 0, max: 2000});
  fc.assert(
    fc.property(times, intervals, (origin, elapsed) => {
      const check = () => checkExitTiming({...exitTiming, origin, elapsed, observedAt: origin + elapsed});
      if (elapsed < 1000) expect(check).not.toThrow();
      else expect(check).toThrow('Exit not proven');
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('reject identical stale pictures, a stale survivor and an incorrect reset parser marker', () => {
  const survivor = {text: 'SURVIVOR', hash: 'complete'};
  const reset = {text: 'RESET', hash: 'different'};
  const sample = {survivor, reset, reference: survivor};
  checkSurvivor(sample);
  expect(() => checkSurvivor({...sample, reset: {...reset, hash: survivor.hash}})).toThrow('Missing visible recovery');
  expect(() => checkSurvivor({...sample, survivor: {...survivor, hash: 'stale'}})).toThrow('Missing visible recovery');
  expect(() => checkSurvivor({...sample, reset: {...reset, text: 'OLD'}})).toThrow('Unexpected reset text');
});

test('the next frame remains in its own open deadline interval', () => {
  const inside = fc.integer({min: 1, max: 999});
  const outside = fc.oneof(fc.integer({max: 0}), fc.integer({min: 1000, max: 5000}));
  fc.assert(
    fc.property(inside, outside, (accepted, rejected) => {
      checkTimedBoundary({...hiddenSample, nextElapsed: accepted}, true);
      expect(() => checkTimedBoundary({...hiddenSample, nextElapsed: rejected}, true)).toThrow(
        'Outside the next frame window'
      );
    }),
    {numRuns: fastCheckRunCount()}
  );
});
