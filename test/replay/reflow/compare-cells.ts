/** @file Check wide-cell continuations and alternate-buffer physical rows. */
import type {Line} from './oracle';
import type {Checkpoint} from './compare-placement';

function wideCellDifferences(lines: readonly Line[]): string[] {
  const differences: string[] = [];
  for (const line of lines) {
    for (let column = 0; column < line.cells.length; column++) {
      const cell = line.cells[column];
      if (!['界', '複', '合'].includes(String(cell[0]))) continue;
      if (cell[1] !== 2 || line.cells[column + 1]?.[1] !== 0)
        differences.push(`wide continuation after ${cell[0]} at column ${column}`);
    }
  }
  return differences;
}

function alternateRowDifferences(lines: readonly Line[], rows: number): string[] {
  const expected = ['ALTabcdefghi', 'jk界Z', 'A複合e\u0301-12345', '6789'];
  // Split panes have extra rows below the fixture. Keep those rows blank
  // without losing the absolute position of the four occupied rows.
  const matches = lines.every((line, index) => line.text === (expected[index] ?? ''));
  return lines.length === rows && matches ? [] : ['alternate-screen no-reflow policy'];
}

/** Example: cellDifferences('primary-original', rows) checks wide-cell continuations. */
export function cellDifferences(id: Checkpoint, lines: readonly Line[], rows = lines.length): string[] {
  const wide = wideCellDifferences(lines);
  return id.startsWith('alternate') ? [...wide, ...alternateRowDifferences(lines, rows)] : wide;
}
