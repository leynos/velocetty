/** @file Verified arithmetic for byte admission and one-byte lookahead. */

/**
 * Accepts a complete byte count only when it fits the limit.
 *
 * @example
 * isWithinSourceLimit(11, 10); // false
 */
//@ requires 0 <= byteCount
//@ requires 0 <= maxBytes
//@ ensures \result === (byteCount <= maxBytes)
export function isWithinSourceLimit(byteCount: number, maxBytes: number): boolean {
  return byteCount <= maxBytes;
}

/**
 * Returns the next bounded read length after bytes already consumed.
 *
 * @example
 * boundedReadLength(10, 10); // 1
 */
//@ requires 0 <= consumedBytes
//@ requires consumedBytes <= maxBytes
//@ requires 0 <= maxBytes
//@ ensures 1 <= \result
//@ ensures consumedBytes + \result <= maxBytes + 1
//@ ensures \result <= 65536
export function boundedReadLength(consumedBytes: number, maxBytes: number): number {
  const remaining = maxBytes + 1 - consumedBytes;
  const chunkSize = 64 * 1024;
  return remaining < chunkSize ? remaining : chunkSize;
}
