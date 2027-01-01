/** @file Verified errno classification and bounded retry admission for user-file writes. */

/** File refusal classes needed by the two write adapters. */
export type FileRefusal = 'missing' | 'permission' | 'busy' | 'other';

/** Success is terminal, just as an exhausted or permanent refusal is. */
export type RetryObservation = FileRefusal | 'success';

/** The caller's attempt budget and wait schedule. Attempts are one-based. */
export type RetryPolicy = {
  readonly maxAttempts: number;
  readonly gapMs: number;
  readonly schedule: 'fixed' | 'linear';
};

/** A scheduled next attempt or a terminal refusal. */
export type RetryDecision =
  | {readonly kind: 'retry'; readonly nextAttempt: number; readonly waitMs: number}
  | {readonly kind: 'stop'};

/**
 * Classifies an errno without exposing an unbounded code in policy state.
 *
 * @example
 * classifyFileRefusal('EBUSY'); // 'busy'
 */
//@ ensures code === 'ENOENT' ==> \result === 'missing'
//@ ensures code === 'EPERM' || code === 'EACCES' ==> \result === 'permission'
//@ ensures code === 'EBUSY' ==> \result === 'busy'
//@ ensures code !== 'ENOENT' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY' ==> \result === 'other'
export function classifyFileRefusal(code: string | undefined): FileRefusal {
  if (code === 'ENOENT') return 'missing';
  if (code === 'EPERM' || code === 'EACCES') return 'permission';
  if (code === 'EBUSY') return 'busy';
  return 'other';
}

/**
 * Admits one retry only for a transient refusal with budget remaining.
 *
 * @example
 * decideRetry('busy', 1, {maxAttempts: 3, gapMs: 50, schedule: 'linear'});
 * // {kind: 'retry', nextAttempt: 2, waitMs: 50}
 */
//@ requires 1 <= attempt
//@ requires attempt <= policy.maxAttempts
//@ requires 1 <= policy.maxAttempts
//@ requires 0 <= policy.gapMs
//@ ensures (refusal === 'permission' || refusal === 'busy') && attempt < policy.maxAttempts ==> \result.kind === 'retry'
//@ ensures \result.kind === 'retry' ==> (refusal === 'permission' || refusal === 'busy')
//@ ensures \result.kind === 'retry' ==> attempt < policy.maxAttempts
//@ ensures \result.kind === 'retry' ==> \result.nextAttempt === attempt + 1
//@ ensures \result.kind === 'retry' ==> 0 <= \result.waitMs
//@ ensures \result.kind === 'retry' && policy.schedule === 'fixed' ==> \result.waitMs === policy.gapMs
//@ ensures \result.kind === 'retry' && policy.schedule === 'linear' ==> \result.waitMs === policy.gapMs * attempt
//@ ensures refusal === 'missing' || refusal === 'other' || refusal === 'success' || attempt === policy.maxAttempts ==> \result.kind === 'stop'
export function decideRetry(refusal: RetryObservation, attempt: number, policy: RetryPolicy): RetryDecision {
  const transient = refusal === 'permission' || refusal === 'busy';
  if (!transient || attempt >= policy.maxAttempts) {
    return {kind: 'stop'};
  }
  return {
    kind: 'retry',
    nextAttempt: attempt + 1,
    waitMs: policy.schedule === 'linear' ? policy.gapMs * attempt : policy.gapMs
  };
}
