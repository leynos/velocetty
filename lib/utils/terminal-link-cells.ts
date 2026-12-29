/** @file Read xterm 5.3 cell geometry and OSC identity without changing the buffer.
 * Supply terminal-web-links.ts and xterm-link-hit.ts with read-only cell
 * spans for automatic link detection and pointer hit testing.
 */
import type {IBufferCell, IBufferRange, Terminal} from '@xterm/xterm';
import {isObject, isNumber} from '@shared/types/guards';

/** xterm 5.3's buffer API returns CellData, which carries the OSC identity. */
export function oscIdentity(cell: IBufferCell | undefined): number | undefined {
  if (!cell || !('extended' in cell)) return;
  const attributes = cell.extended;
  if (!isObject(attributes) || !('urlId' in attributes)) return;
  return isNumber(attributes.urlId) ? attributes.urlId : undefined;
}

// A wide glyph wraps before the rightmost column and leaves one empty cell.
export function wrappedWidth(terminal: Terminal, row: number) {
  const buffer = terminal.buffer.active;
  const last = buffer.getLine(row - 1)?.getCell(terminal.cols - 1);
  if (last?.getChars() !== '' || last.getWidth() !== 1) return terminal.cols;
  const first = buffer.getLine(row)?.getCell(0);
  return first?.getWidth() === 2 ? terminal.cols - 1 : terminal.cols;
}
export const anchorId = (terminal: Terminal, {start}: IBufferRange) =>
  oscIdentity(terminal.buffer.active.getLine(start.y - 1)?.getCell(start.x - 1));

export const touchesWrappedEdge = (range: IBufferRange, cols: number, edge: 'start' | 'end'): boolean => {
  if (edge === 'start') return range.start.x === 1;
  return range.end.x >= cols;
};

const rangeText = (terminal: Terminal, range: IBufferRange): string | null => {
  const parts: string[] = [];
  for (let row = range.start.y; row <= range.end.y; row += 1) {
    const line = terminal.buffer.active.getLine(row - 1);
    if (!line) return null;
    const start = row === range.start.y ? range.start.x - 1 : 0;
    const end = row === range.end.y ? range.end.x : terminal.cols;
    parts.push(line.translateToString(false, start, end));
  }
  return parts.join('');
};

export const rangesText = (terminal: Terminal, ranges: readonly IBufferRange[]): string | null => {
  const parts: string[] = [];
  for (const range of ranges) {
    const text = rangeText(terminal, range);
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join('');
};
