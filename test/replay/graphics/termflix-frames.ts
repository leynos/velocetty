/**
 * @file Extract the common plasma prefix for the Termflix xterm comparisons.
 * Interrupted recordings can end in a cleanup marker after a partial colour sequence.
 */
const start = '\x1B[?2026h';
const end = '\x1B[?2026l';
const reset = '\x1B[0m';
const preamble = '\x1B[?1049h\x1B[?25l';

/** For example, passing 1 checks just the first synchronized update. */
export function completeFrames(raw: Uint8Array, count = 19) {
  const text = new TextDecoder('utf-8', {fatal: true}).decode(raw);
  const parts = text.split(end);
  return Array.from({length: count}, (_, index) => {
    const part = parts[index];
    const prefix = index === 0 ? preamble + start : start;
    const hasClosingMarker = index + 1 < parts.length;
    const complete = hasClosingMarker && part.startsWith(prefix) && part.endsWith(reset);
    if (!complete) {
      throw new Error(`Incomplete Termflix frame ${index + 1}`);
    }
    return part + end;
  });
}
