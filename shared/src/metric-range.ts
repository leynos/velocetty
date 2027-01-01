/** @file Saturate finite telemetry values independently of transport offsets. */

/** Example: clampFiniteMetric(-3) returns zero. */
//@ ensures \result >= 0
//@ ensures \result <= 9007199254740991
//@ ensures value <= 0 ==> \result == 0
//@ ensures value >= 9007199254740991 ==> \result == 9007199254740991
//@ ensures value > 0 && value < 9007199254740991 ==> \result == value
export function clampFiniteMetric(value: number): number {
  if (value <= 0) return 0;
  if (value >= 9_007_199_254_740_991) return 9_007_199_254_740_991;
  return value;
}

/** Example: increment(2) records the third occurrence. */
//@ requires count >= 0 && count <= 9007199254740991
//@ ensures \result >= count && \result <= 9007199254740991
//@ ensures count < 9007199254740991 ==> \result == count + 1
export function increment(count: number): number {
  if (count >= 9_007_199_254_740_991) return count;
  return count + 1;
}
