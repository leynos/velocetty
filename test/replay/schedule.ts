/** @file Preserve the fixture's clock and byte cuts while stopping at parser barriers. */

type Chunk = {offset: number; length: number; atMs: number};

/** Example: cuts([{offset: 0, length: 3, atMs: 4}], 1, 3) continues the original write at byte one. */
export function cuts(chunks: readonly Chunk[], start: number, end: number) {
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
