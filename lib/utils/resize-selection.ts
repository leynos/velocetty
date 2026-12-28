/** @file Preserve a stable single-line selection when a vertical xterm resize clears it. */

type Point = {x: number; y: number};
type Line = {
  isWrapped: boolean;
  translateToString(trimRight: boolean, start?: number, end?: number): string;
};
type Screen = {
  type: string;
  baseY: number;
  cursorY: number;
  getLine(row: number): Line | undefined;
};
type Marker = {line: number; dispose(): void};
type SelectionTerminal = {
  rows: number;
  cols: number;
  buffer: {active: Screen};
  getSelectionPosition(): {start: Point; end: Point} | undefined;
  getSelection(): string;
  hasSelection(): boolean;
  registerMarker(offset: number): Marker | undefined;
  select(column: number, row: number, length: number): void;
  clearSelection(): void;
};

function unwrappedLine(buffer: Screen, row: number) {
  const line = buffer.getLine(row);
  if (line?.isWrapped || buffer.getLine(row + 1)?.isWrapped) return;
  return line;
}

function singleLineRange(term: SelectionTerminal) {
  const range = term.getSelectionPosition();
  if (!range || range.start.y !== range.end.y) return;
  const {x, y} = range.start;
  const end = range.end.x;
  if (end <= x || end > term.cols) return;
  return {x, y, end};
}

function capture(term: SelectionTerminal) {
  const range = singleLineRange(term);
  if (!range) return;
  const {x, y, end} = range;
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return;
  const line = unwrappedLine(buffer, y);
  if (!line) return;
  const selected = term.getSelection();
  if (line.translateToString(false, x, end) !== selected) return;
  const text = line.translateToString(true);
  // Identical text on a neighbouring row cannot prove this row survived a trim.
  const marker = term.registerMarker(y - buffer.baseY - buffer.cursorY);
  if (!marker) return;
  return {buffer, marker, rows: term.rows, x, y, end, selected, text};
}

type Saved = NonNullable<ReturnType<typeof capture>>;

function sameLine(term: SelectionTerminal, {buffer, marker, y, end, x, selected, text}: Saved) {
  if (term.buffer.active !== buffer || marker.line !== y) return false;
  if (end > term.cols) return false;
  const line = unwrappedLine(buffer, y);
  if (line?.translateToString(true) !== text) return false;
  return line.translateToString(false, x, end) === selected;
}

function restore(term: SelectionTerminal, saved: Saved) {
  const {rows, x, y, end, selected} = saved;
  if (term.rows === rows || term.hasSelection()) return;
  if (!sameLine(term, saved)) return;
  // xterm counts cells, not UTF-16 units. Wide and combining characters differ.
  term.select(x, y, end - x);
  if (term.getSelection() !== selected) term.clearSelection();
}

/**
 * Run one synchronous fit or resize while tracking only an unambiguous range.
 * Example: resizeWithSelection(term, () => fitAddon.fit()) keeps a stable selection.
 */
export function resizeWithSelection(term: SelectionTerminal, resize: () => void) {
  const saved = capture(term);
  try {
    resize();
    if (saved) restore(term, saved);
  } finally {
    saved?.marker.dispose();
  }
}
