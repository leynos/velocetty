/**
 * @file Original synthetic cell workload based on the frame protocol in OpenAI Codex.
 * See docs/recap-cell-probe.md for the pinned Apache-2.0 reference and differences.
 */
const csi = '\x1B[';
const quadrants = '▘▝▗▖';
const scenes = ['07 commits', '12 reviews', '03 releases'];
export const rates = [15, 30, 60, 0] as const;

function compose(index: number, cols: number) {
  const caption = scenes[Math.floor(index / 8)];
  const stamp = String(index).padStart(2, '0');
  const pixels = Array.from({length: cols}, (_, x) => quadrants.charAt((x + index) % 4)).join('');
  const ink = 128 + index;
  const text = stamp + ' ' + caption;
  const lines = [text.slice(0, cols), text.slice(cols)];
  const start =
    csi +
    '?2026h' +
    csi +
    '?7l' +
    csi +
    '2J' +
    csi +
    'H' +
    csi +
    '38;2;' +
    ink +
    ';99;71m' +
    csi +
    '48;2;3;10;24m' +
    pixels;
  const end =
    csi +
    '2;1H' +
    lines[0] +
    csi +
    '3;1H' +
    lines[1] +
    csi +
    '4;1H' +
    stamp +
    csi +
    '0m' +
    csi +
    '?7h' +
    csi +
    '?2026l';
  return {index, cols, start, end, lines: [pixels, ...lines, stamp], ink};
}

/** Example: frame eight begins the narrow review scene at a fixed logical time. */
export function recap() {
  return Array.from({length: 24}, (_, index) => compose(index, index >= 8 && index < 16 ? 10 : 18));
}
export type Frame = ReturnType<typeof compose>;
