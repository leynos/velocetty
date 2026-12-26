/** @file Convert xterm buffer coordinates into CSS pixels for cursor hooks. */
import type {Terminal} from '@xterm/xterm';

/** Example: column 2 on an 800px, 80-column screen starts at 20px. */
export function cursorFrame({cols, rows, buffer, element}: Pick<Terminal, 'cols' | 'rows' | 'buffer' | 'element'>) {
  // Use the grid alone. The outer terminal includes scrollbar and padding.
  const screen = element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  if (!screen) return;
  if (cols <= 0 || rows <= 0) return;
  if (screen.width <= 0 || screen.height <= 0) return;
  const width = screen.width / cols;
  const height = screen.height / rows;
  const {cursorX: col, cursorY: row} = buffer.active;
  return {x: col * width, y: row * height, width, height, col, row};
}
