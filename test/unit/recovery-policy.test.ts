/** @file Reject early release, stuck updates, stale timers and stale screenshots. */
import {expect, test} from 'bun:test';
import {createHash} from 'node:crypto';
import {checkBoundary, checkProgress, checkFrames, recoveryTrace} from '../replay/recovery-policy';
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
