/** @file Tests restore-generation decisions without DOM or xterm objects. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {OutputRestoreBarrier, RESTORE_TIMEOUT_MS, type VisibilityChange} from '../../lib/utils/output-restore-barrier';

function requestedToken(change: VisibilityChange): number {
  if (change === 'unchanged' || change === 'hidden') throw new Error('Expected a restore request');
  return change.token;
}

test('only the first barrier can release the matching generation after a fresh render', () => {
  const barrier = new OutputRestoreBarrier();
  barrier.updateVisibility({visible: false, now: 0});
  const token = requestedToken(barrier.updateVisibility({visible: true, now: 20}));

  expect(barrier.acceptBarrier({token, target: 4})).toBe(true);
  expect(barrier.acceptBarrier({token, target: 40})).toBe(false);
  expect(barrier.reveal({completed: 3, now: 29})).toBeUndefined();
  expect(barrier.reveal({completed: 4, now: 30})).toEqual({
    reason: 'rendered',
    report: {kind: 'revealed', token, target: 4, completed: 4, latencyMs: 10}
  });
  expect(barrier.reveal({completed: 40, now: 31})).toBeUndefined();
  expect(barrier.expire({token, completed: 40, now: 32})).toBeUndefined();
});

test('expiry reports only for the currently waiting generation', () => {
  const barrier = new OutputRestoreBarrier();
  barrier.updateVisibility({visible: false, now: 0});
  const firstToken = requestedToken(barrier.updateVisibility({visible: true, now: 10}));

  barrier.updateVisibility({visible: false, now: 20});
  const secondToken = requestedToken(barrier.updateVisibility({visible: true, now: 30}));

  expect(RESTORE_TIMEOUT_MS).toBe(2000);
  expect(barrier.expire({token: firstToken, completed: 8, now: 30 + RESTORE_TIMEOUT_MS})).toBeUndefined();
  expect(barrier.expire({token: secondToken, completed: 8, now: 30 + RESTORE_TIMEOUT_MS})).toEqual({
    reason: 'timeout',
    report: {kind: 'timeout', token: secondToken, target: undefined, completed: 8, latencyMs: RESTORE_TIMEOUT_MS}
  });
  expect(barrier.expire({token: secondToken, completed: 9, now: 40 + RESTORE_TIMEOUT_MS})).toBeUndefined();
});

test('late replies and expiries cannot complete a newer restore generation', () => {
  const restoreTargets = fc.array(fc.nat(), {minLength: 2, maxLength: 25});
  fc.assert(
    fc.property(restoreTargets, (targets) => {
      const barrier = new OutputRestoreBarrier();
      let previous = 0;
      for (const [index, target] of targets.entries()) {
        const now = index * 2;
        barrier.updateVisibility({visible: false, now});
        const token = requestedToken(barrier.updateVisibility({visible: true, now: now + 1}));
        expect(token).toBeGreaterThan(previous);
        expect(barrier.acceptBarrier({token: previous, target})).toBe(false);
        expect(barrier.expire({token: previous, completed: target, now: now + 1})).toBeUndefined();
        expect(barrier.acceptBarrier({token, target})).toBe(true);
        expect(barrier.canReveal(target)).toBe(true);
        previous = token;
      }
    }),
    {numRuns: fastCheckRunCount(), seed: 316}
  );
});

test('invalid byte targets leave the current restore generation unchanged', () => {
  const barrier = new OutputRestoreBarrier();
  barrier.updateVisibility({visible: false, now: 0});
  const token = requestedToken(barrier.updateVisibility({visible: true, now: 20}));
  const before = barrier.snapshot();
  for (const target of [Number.MAX_SAFE_INTEGER + 1, -1, 1.5, Number.NaN]) {
    expect(barrier.acceptBarrier({token, target})).toBe(false);
    expect(barrier.snapshot()).toEqual(before);
  }
  expect(barrier.acceptBarrier({token, target: 0})).toBe(true);
});
