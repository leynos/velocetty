/**
 * @file Hash visible terminal cells and their rendering attributes.
 * Both fixtures.test.ts and termflix.test.ts use these hashes for xterm snapshots.
 */
import {createHash} from 'node:crypto';
import type {IBufferCell, Terminal} from 'xterm';

function cellAttributes(cell: IBufferCell | undefined) {
  return [
    cell?.getChars(),
    cell?.getWidth(),
    cell?.getFgColorMode(),
    cell?.getFgColor(),
    cell?.getBgColorMode(),
    cell?.getBgColor(),
    cell?.isInverse()
  ];
}

function rowCells(terminal: Terminal, row: number, cols: number) {
  const line = terminal.buffer.active.getLine(row);
  return Array.from({length: cols}, (_, column) => cellAttributes(line?.getCell(column)));
}

/** Example: terminalCells(term) captures the entire visible grid before selecting a crop. */
export function terminalCells(terminal: Terminal, cols = terminal.cols, rows = terminal.rows) {
  return Array.from({length: rows}, (_, row) => rowCells(terminal, row, cols));
}

/** Example: terminalCellDigest(term, 36, 16) hashes the top-left 36 by 16 cells. */
export function terminalCellDigest(terminal: Terminal, cols = terminal.cols, rows = terminal.rows) {
  const cells = terminalCells(terminal, cols, rows);
  return createHash('sha256').update(JSON.stringify(cells)).digest('hex');
}
