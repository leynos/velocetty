/** @file Reject early release, stuck updates, stale timers and stale screenshots. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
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
