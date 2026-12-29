/**
 * @file Match a selected logical record across a synchronous xterm resize.
 * The resize adapter owns all markers and any change to the selection.
 */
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
export type Marker = {line: number; dispose(): void};
export type SelectionTerminal = {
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

type Range = {start: Point; end: Point};

function validRange({start, end}: Range, columns: number) {
  if (start.y > end.y) return false;
  if (end.x <= 0 || end.x > columns) return false;
  return start.y !== end.y || start.x < end.x;
}

// Reject hard breaks and partial wrap chains before allocating any markers.
// The ordinary vertical resize path compares every row at its original width.
function logicalLine(buffer: Screen, {start, end}: Range, columns: number) {
  if (buffer.getLine(end.y + 1)?.isWrapped) return;
  const lines: string[] = [];
  const parts: string[] = [];
  for (let row = start.y; row <= end.y; row++) {
    const line = buffer.getLine(row);
    if (!line || line.isWrapped !== (row !== start.y)) return;
    const from = row === start.y ? start.x : 0;
    const to = row === end.y ? end.x : columns;
    // Ignore new trailing padding only on the legacy single-row path, where
    // column changes are allowed. Wrapped rows must match in full.
    lines.push(line.translateToString(start.y === end.y));
    parts.push(line.translateToString(false, from, to));
  }
  return {lines, selected: parts.join('')};
}

/** Example: capture(term) records a normal-buffer selection before a fit. */
export function capture(term: SelectionTerminal) {
  const range = term.getSelectionPosition();
  if (!range || !validRange(range, term.cols)) return;
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return;
  const line = logicalLine(buffer, range, term.cols);
  if (!line || line.selected !== term.getSelection()) return;
  const {start, end} = range;
  // xterm counts cells, not UTF-16 units. Wide and combining characters differ.
  const length = (end.y - start.y) * term.cols + end.x - start.x;
  return {buffer, range, length, cols: term.cols, rows: term.rows, ...line};
}

export type Saved = NonNullable<ReturnType<typeof capture>>;

function sameLine(term: SelectionTerminal, saved: Saved) {
  if (term.buffer.active !== saved.buffer || saved.buffer.type !== 'normal') return false;
  if (saved.lines.length > 1 && term.cols !== saved.cols) return false;
  if (term.cols < saved.range.end.x) return false;
  const current = logicalLine(saved.buffer, saved.range, term.cols);
  if (current?.selected !== saved.selected) return false;
  return saved.lines.every((text, index) => current.lines[index] === text);
}

// Widening can remove continuation rows and their markers. Only the start
// marker can anchor a complete record that now fits on one physical row.
function matchesUnwrappedRecord(term: SelectionTerminal, saved: Saved) {
  const {buffer, range, length, selected} = saved;
  if (term.buffer.active !== buffer || buffer.type !== 'normal') return false;
  if (range.start.x !== 0 || length > term.cols) return false;
  if (saved.lines.join('').trimEnd() !== selected) return false;
  const end = {x: length, y: range.start.y};
  const current = logicalLine(buffer, {start: range.start, end}, term.cols);
  return current?.selected === selected && current.lines[0] === selected;
}

/** Example: reject a matching record when its first marker has been trimmed. */
export function unchangedRecord(term: SelectionTerminal, saved: Saved, markers: Marker[]) {
  const {y} = saved.range.start;
  if (markers.length !== saved.lines.length || markers[0]?.line !== y) return false;
  if (saved.lines.length > 1 && term.cols > saved.cols) return matchesUnwrappedRecord(term, saved);
  if (markers.some((marker, index) => marker.line !== y + index)) return false;
  return sameLine(term, saved);
}
