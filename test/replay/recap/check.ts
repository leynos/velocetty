/** @file Compare every recap cell with pinned offline text and colours. */
import type {Frame} from './frames';
import type {RecapState} from './measure';

type Row = RecapState['rows'][number];

function packed(rgb: number[]) {
  return rgb[0] * 65_536 + rgb[1] * 256 + rgb[2];
}

function expectedColour(frame: Frame, x: number, y: number) {
  if (x >= frame.lines[y].length) return {fg: null, bg: null};
  const band = y < 6 ? '▘▝▗▖'.indexOf(frame.lines[y].charAt(x)) : 0;
  const {fg, bg} = frame.colours[band];
  return {fg: packed(fg), bg: packed(bg)};
}

function checkCell(frame: Frame, cell: Row['cells'][number], x: number, y: number) {
  const {fg, bg} = expectedColour(frame, x, y);
  if (cell.chars !== frame.lines[y].charAt(x) || cell.width !== 1) throw new Error(`Glyph mismatch at ${x},${y}`);
  if (cell.fg !== fg || cell.bg !== bg) throw new Error(`RGB mismatch at ${x},${y}`);
}

function checkRow(row: Row, frame: Frame, y: number) {
  if (row.wrapped || row.cells.length !== frame.cols) throw new Error(`Invalid geometry on row ${y}`);
  for (const [x, cell] of row.cells.entries()) {
    checkCell(frame, cell, x, y);
  }
}

function checkCursor(state: RecapState) {
  if (state.baseY !== 0 || state.type !== 'alternate') throw new Error('Unexpected scroll or buffer');
  if (state.cursorX !== 2 || state.cursorY !== 8) throw new Error('Unexpected cursor');
}
function checkModes(state: RecapState, strict: boolean) {
  if (state.wrapDuringPaint || !state.wrap) throw new Error('Unexpected wrapping mode');
  if (state.synchronized !== strict || !state.released) throw new Error('Unexpected synchronized mode');
}

/** Example: a changed colour in the last quadrant fails independently of the caption. */
export function checkState(frame: Frame, state: RecapState, strict: boolean) {
  checkCursor(state);
  checkModes(state, strict);
  if (state.rows.length !== frame.lines.length) throw new Error('Unexpected viewport height');
  state.rows.forEach((row, y) => checkRow(row, frame, y));
}
