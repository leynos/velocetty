/**
 * @file Check final replay invariants and their negative controls.
 *
 * `pool-scenario.ts` owns ordering; these assertions remain independent of the
 * browser commands that collect their inputs.
 */
import assert from 'node:assert/strict';
import {verifyCleanup} from './pool-cleanup';
import {verifyPane, type ExpectedPane} from './pool-checks';
import type {Probe} from './launch';
import type {PoolRunState} from './pool-report';
import type {PaneState} from './pool-probe';

type FinalCheckpointRequest = {
  final: readonly PaneState[];
  state: PoolRunState;
  actual: Probe['actual'];
};

/** Example: check the final pane and keep negative controls sensitive to lost evidence. */
export function verifyFinalCheckpoint({final, state, actual}: FinalCheckpointRequest) {
  const [first] = final;
  assert.ok(first, 'Missing final pane');
  const owner: ExpectedPane | undefined = state.expected.get(first.uid);
  assert.ok(owner, 'Unknown final pane');
  verifyPane(first, owner);
  assert.ok(state.cleanup[0], 'Missing cleanup evidence');
  verifyCleanup(state.cleanup[0], actual === 'webgl');
  assert.throws(() => verifyPane({...first, records: first.records.slice(1)}, owner), /PTY record/);
  assert.throws(() => verifyPane({...first, selection: ''}, owner), /Lost selection/);
  assert.throws(() => verifyCleanup({...state.cleanup[0], retryPending: true}, actual === 'webgl'), /retry timer/);
  return {missingRecord: 'rejected', lostSelection: 'rejected', pendingRetry: 'rejected'} as const;
}

/** Example: reject a WebGL run that never inspected an attached owner before closure. */
export function verifyLiveOwnerWasChecked(state: PoolRunState) {
  assert.ok(
    state.cleanup.some((sample) => sample.owned),
    'No live owner checked at closure'
  );
}
