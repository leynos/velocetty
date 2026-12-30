/**
 * @file Compare observed delayed-wrap checkpoints with the trace oracle.
 * The replay runner uses this pure result to choose the normal or evidence
 * path, while border unit tests exercise the exact assertion boundary.
 */
import assert from 'node:assert/strict';
import type {BorderObservation} from './border-reader';
import type {BorderTraceStep} from './border-trace';

export type TrialComparison = Readonly<{passed: true}> | Readonly<{passed: false; checkpoint: number; error: Error}>;

/** Example: compareTrial(trace, observations) returns a failed result for a premature base-row change. */
export function compareTrial(
  trace: readonly BorderTraceStep[],
  observed: readonly BorderObservation[]
): TrialComparison {
  if (trace.length !== observed.length) {
    const checkpoint = Math.min(trace.length, observed.length);
    return {
      passed: false,
      checkpoint,
      error: new Error(`Expected ${trace.length} checkpoints but observed ${observed.length}`)
    };
  }

  const checkpointCount = Math.max(trace.length, observed.length);
  for (let checkpoint = 0; checkpoint < checkpointCount; checkpoint += 1) {
    try {
      assert.deepEqual(observed[checkpoint], trace[checkpoint]?.expected);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return {passed: false, checkpoint, error};
    }
  }
  return {passed: true};
}
