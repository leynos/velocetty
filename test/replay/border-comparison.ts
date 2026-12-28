/**
 * @file Compare observed delayed-wrap checkpoints with the trace oracle.
 * The replay runner uses this pure result to choose the normal or evidence
 * path, while border unit tests exercise the exact assertion boundary.
 */
import assert from 'node:assert/strict';
import type {BorderObservation} from './border-reader';
import type {BorderTraceStep} from './border-trace';

export type TrialComparison = Readonly<{passed: true}> | Readonly<{passed: false; error: Error}>;

/** Example: compareTrial(trace, observations) returns a failed result for a premature base-row change. */
export function compareTrial(
  trace: readonly BorderTraceStep[],
  observed: readonly BorderObservation[]
): TrialComparison {
  try {
    assert.deepEqual(
      observed,
      trace.map((step) => step.expected)
    );
    return {passed: true};
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {passed: false, error};
  }
}
