/** @file Convert xterm buffer coordinates into viewport-relative CSS pixels for cursor hooks. */
import type {IBuffer, Terminal} from '@xterm/xterm';

type CursorGrid = Pick<Terminal, 'cols' | 'rows' | 'element'> & {
  readonly buffer: {readonly active: Pick<IBuffer, 'cursorX' | 'cursorY' | 'baseY' | 'viewportY'>};
};

/** Example: scrolling up two lines moves a cursor on buffer row 3 to visible row 5. */
function visiblePosition({cols, rows, buffer}: CursorGrid) {
  const {cursorX, cursorY, baseY, viewportY} = buffer.active;
  const row = baseY + cursorY - viewportY;
  if (row < 0 || row >= rows) return;
  if (cols <= 0) return;
  if (cursorX < 0 || cursorX > cols) return;

  // During pending wrap xterm exposes one past the right edge but paints the final cell.
  return {col: Math.min(cursorX, cols - 1), row};
}

/** Example: column 2 on an 800px, 80-column screen starts at 20px. */
export function cursorFrame(terminal: CursorGrid) {
  const position = visiblePosition(terminal);
  if (!position) return;
  const {col, row} = position;
  const {element, cols, rows} = terminal;
  // The outer terminal includes scrollbar and padding. Only measure its connected grid.
  const grid = element?.querySelector('.xterm-screen');
  if (!grid?.isConnected) return;
  const screen = grid.getBoundingClientRect();
  if (screen.width <= 0 || screen.height <= 0) return;
  const width = screen.width / cols;
  const height = screen.height / rows;
  return {x: col * width, y: row * height, width, height, col, row};
}
