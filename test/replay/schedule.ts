/**
 * @file Preserve the fixture's clock and byte cuts while stopping at parser barriers.
 * pty.ts and writer.ts retain the previous deadline so a pause never adds the
 * elapsed time of an earlier block.
 */

import type {Request} from './protocol';

/** Preserve the interval from the last write before a checkpoint pause. */
export function previousDeadline(chunks: readonly Request[], start: number) {
  return chunks.findLast(({offset}) => offset < start)?.atMs ?? 0;
}

/** Compute the next wait using the paused fixture clock. */
export function remainingDelay(atMs: number, previousAtMs: number, elapsedMs: number) {
  return Math.max(0, atMs - previousAtMs - elapsedMs);
}

/** Example: cuts([{offset: 0, length: 3, atMs: 4}], 1, 3) continues the original write at byte one. */
export function cuts(chunks: readonly Request[], start: number, end: number) {
  const pieces = [];
  let cursor = start;
  for (const {offset, length, atMs} of chunks) {
    const from = Math.max(start, offset);
    const to = Math.min(end, offset + length);
    if (from >= to) continue;
    if (from !== cursor) throw new Error('Non-contiguous chunk schedule');
    pieces.push({offset: from, length: to - from, atMs});
    cursor = to;
  }
  if (cursor !== end) throw new Error('Incomplete chunk schedule');
  return pieces;
}
