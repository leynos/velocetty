/** @file Accumulate decoded PTY source bytes without saturating offsets. */

/** Example: addSourceBytes(8, 4) advances a byte prefix to 12. */
//@ requires prefix >= 0
//@ requires written >= 0
//@ requires prefix + written <= 9007199254740991
//@ ensures \result == prefix + written
//@ ensures \result >= prefix
//@ ensures \result <= 9007199254740991
export function addSourceBytes(prefix: number, written: number): number {
  return prefix + written;
}
