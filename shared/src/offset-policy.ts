/** @file Exact byte-offset decisions after validation as safe integers. */

export type OffsetRefusalReason = 'closed' | 'exhausted' | 'invalid';
export type OffsetDecision =
  | {kind: 'accepted'; total: number}
  | {kind: 'refused'; reason: OffsetRefusalReason; total: number};

/** Example: isSafeOffset(12) accepts an exact non-negative integer offset. */
export const isSafeOffset = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

/** Example: decideOffsetAdvance(8, 4) accepts total 12. */
export function decideOffsetAdvance(current: number, delta: number): OffsetDecision {
  if (!isSafeOffset(current) || !isSafeOffset(delta)) return {kind: 'refused', reason: 'invalid', total: current};
  const total = advanceOffset(current, delta);
  if (delta > 0 && total === current) return {kind: 'refused', reason: 'exhausted', total};
  return {kind: 'accepted', total};
}

/** Proved integer arithmetic for validated offsets. */
//@ requires current >= 0 && current <= 9007199254740991
//@ requires delta >= 0 && delta <= 9007199254740991
//@ ensures \result >= current && \result <= 9007199254740991
//@ ensures delta > 9007199254740991 - current ==> \result === current
//@ ensures delta <= 9007199254740991 - current ==> \result === current + delta
function advanceOffset(current: number, delta: number): number {
  return delta > 9_007_199_254_740_991 - current ? current : current + delta;
}

/** Example: admitCompletion(2, 5, 4) advances to 4. */
//@ requires previous >= 0 && previous <= received
//@ ensures previous <= \result && \result <= received
//@ ensures proposed < previous || proposed > received ==> \result === previous
//@ ensures previous <= proposed && proposed <= received ==> \result === proposed
export function admitCompletion(previous: number, received: number, proposed: number): number {
  return proposed < previous || proposed > received ? previous : proposed;
}

/** Example: pendingBytes(7, 5) returns 2. */
//@ requires acknowledged >= 0 && acknowledged <= produced
//@ ensures \result >= 0 && \result + acknowledged === produced
export function pendingBytes(produced: number, acknowledged: number): number {
  return produced - acknowledged;
}

/** Example: remainPaused(true, 128, 128, 512) returns false. */
//@ requires low >= 0 && high > low && pending >= 0
//@ ensures paused ==> (\result === (pending > low))
//@ ensures !paused ==> (\result === (pending >= high))
export function remainPaused(paused: boolean, pending: number, low: number, high: number): boolean {
  return paused ? pending > low : pending >= high;
}
