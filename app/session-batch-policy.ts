/** @file Decide admission, threshold flushing and final publication for a PTY generation. */

/** Example: shouldFlushBatch(6, 4, 10) flushes before appending. */
//@ requires current >= 0 && incoming >= 0 && threshold > 0
//@ ensures \result === (current + incoming >= threshold)
export function shouldFlushBatch(current: number, incoming: number, threshold: number): boolean {
  return current + incoming >= threshold;
}

/** Example: canPublishBatch(false, true) accepts a live pending callback. */
//@ ensures \result === (!finished && pending)
export function canPublishBatch(finished: boolean, pending: boolean): boolean {
  return !finished && pending;
}

/** Example: finishOnce(false) permits the first decoder drain. */
//@ ensures \result === !finished
export function finishOnce(finished: boolean): boolean {
  return !finished;
}
