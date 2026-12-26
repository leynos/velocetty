/** @file Validate safe cumulative output offsets at renderer boundaries. */

/** Validates parser acknowledgement metadata from plugin middleware.
 * Example: isOutputByteOffset(12) returns true, while NaN returns false.
 */
export const isOutputByteOffset = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
