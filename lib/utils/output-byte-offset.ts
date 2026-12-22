/** @file Pure UTF-8 source-byte counting and safe cumulative-offset validation. */
/** Counts UTF-8 bytes without allocating an encoded copy.
 * Example: utf8ByteLength('é😀') returns 6.
 */
export function utf8ByteLength(data: string): number {
  let bytes = 0;
  for (const character of data) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) bytes++;
    else if (code < 2048) bytes += 2;
    else bytes += character.length === 2 ? 4 : 3;
  }
  return bytes;
}

/** Validates parser acknowledgement metadata from plugin middleware.
 * Example: isOutputByteOffset(12) returns true, while NaN returns false.
 */
export const isOutputByteOffset = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
