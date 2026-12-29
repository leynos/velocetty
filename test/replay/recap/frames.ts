/**
 * @file Original synthetic cell workload based on the frame protocol in OpenAI Codex.
 * See docs/recap-cell-probe.md for the pinned Apache-2.0 reference and differences.
 */
const csi = '\x1B[';
const quadrants = '▘▝▗▖';
const scenes = ['07 commits', '12 reviews', '03 releases'];
export const rates = [15, 30, 60, 0] as const;
const artRows = 6;

function palette(index: number) {
  return Array.from({length: 4}, (_, band) => ({
    fg: [128 + index, 99 + band * 30, 71 + band * 12],
    bg: [3 + band * 12, 10 + index, 24 + band * 20]
  }));
}

function style({fg, bg}: ReturnType<typeof palette>[number]) {
  return `${csi}38;2;${fg.join(';')};48;2;${bg.join(';')}m`;
}

function compose(index: number, cols: number) {
  const caption = scenes[Math.floor(index / 8)];
  const stamp = String(index).padStart(2, '0');
  const text = `${stamp} ${caption}`;
  const lines = [text.slice(0, cols), text.slice(cols)];
  const colours = palette(index);
  const pixels = Array.from({length: artRows}, (_, y) =>
    Array.from({length: cols}, (_, x) => quadrants.charAt((x + y + index) % 4)).join('')
  );
  const paint = pixels
    .map((row, y) => {
      const cells = Array.from(row, (glyph) => style(colours[quadrants.indexOf(glyph)]) + glyph);
      return `${csi}${y + 1};1H${cells.join('')}`;
    })
    .join('');
  const start = `${csi}?2026h${csi}?7l${csi}2J${paint}`;
  const end = `${style(colours[0])}${csi}7;1H${lines[0]}${csi}8;1H${lines[1]}${csi}9;1H${stamp}${csi}0m${csi}?7h${csi}?2026l`;
  return {index, cols, start, end, lines: [...pixels, ...lines, stamp], colours};
}

/** Example: frame eight begins the narrow review scene at a fixed logical time. */
export function recap() {
  return Array.from({length: 24}, (_, index) => compose(index, index >= 8 && index < 16 ? 10 : 28));
}
export type Frame = ReturnType<typeof compose>;
