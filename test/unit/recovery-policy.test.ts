/** @file Reject early release, stuck updates, stale timers and stale screenshots. */
import {expect, test} from 'bun:test';
import {checkBoundary, checkProgress} from '../replay/recovery-policy';
const valid = {before: true, after: false, next: true, closed: false};
test('accept a single release followed by a new synchronized update', () => {
  checkBoundary(valid);
  checkProgress('first', 'last', 'last');
});
for (const field of ['before', 'after', 'next', 'closed'] as const) {
  test('reject incorrect timer state at ' + field, () => {
    expect(() => checkBoundary({...valid, [field]: !valid[field]})).toThrow();
  });
}
test('reject a hidden or stale intermediate image', () => {
  expect(() => checkProgress('first', 'first', 'last')).toThrow();
  expect(() => checkProgress('first', 'last', 'first')).toThrow();
});
