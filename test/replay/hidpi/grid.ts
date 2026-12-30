/** @file Synthetic one-way terminal grid shared by device-scale trials. The final sentinel follows the SIXEL. */
import {digest} from './raster';

export const geometry = {columns: 46, rows: 14};
const lines = [
  String.raw`HI-DPI  0123456789  Il1|  O0  /\  ()[]  {}  @#`,
  '┌───────────────┬───────────────┐',
  '│  ─── │ ═══ ║  │  ⠁ ⠃ ⠇ ⡇ ⣇ ⣧ ⣷ ⣿ │',
  '├───────────────┼───────────────┤',
  '│  ╭──╮ ╭──╮    │  ◇  ◆  ○  ●   │',
  '└───────────────┴───────────────┘',
  'e\u0301 界 漢字 🚀',
  '\x1B[31mred \x1B[32mgreen \x1B[34mblue \x1B[0mnormal'
];
// Two alternating six-pixel strips. Advertise an explicit 24 × 12 raster.
const image = '\x1BP0;1;0q"1;1;24;12#1;2;100;60;0#2;2;0;60;100#1!12~#2!12~-#2!12~#1!12~\x1B\\';
const sentinel = 'HIDPI-END';
export const grid = Buffer.from(`\x1B[?25l\x1B[2J\x1B[H${lines.join('\r\n')}\x1B[10;1H${image}\x1B[14;1H${sentinel}`);

type GridRow = {text: string; cells: readonly (readonly unknown[])[]};

/** Example: fitted rows beyond the 46 × 14 fixture do not change its cell digest. */
export function normalizedCellDigest(rows: readonly GridRow[]) {
  const cells = rows.slice(0, geometry.rows).map((row) => row.cells.slice(0, geometry.columns));
  return digest(Buffer.from(JSON.stringify(cells)));
}

function hasMixedWidths(cells: GridRow['cells']) {
  const combined = cells.at(0);
  if (combined?.[0] !== 'e\u0301' || combined[1] !== 1) return false;
  return cells.at(2)?.[1] === 2 && cells.at(3)?.[1] === 0;
}

/** Example: assertGrid(snapshot.lines) rejects stale or corrupted text independently of the raster. */
export function assertGrid(rows: readonly GridRow[]) {
  const plain = [...lines.slice(0, 7), 'red green blue normal'];
  if (plain.some((text, index) => rows[index]?.text !== text) || rows[13]?.text !== sentinel)
    throw new Error('Unexpected synthetic grid contents');
  if (!hasMixedWidths(rows[6].cells)) throw new Error('Unexpected combining or double-width cells');
}
