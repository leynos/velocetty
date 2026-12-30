/**
 * @file Match a selected normal-buffer range across a synchronous xterm resize.
 * The resize adapter owns all markers and any change to the selection.
 */
type Point = {x: number; y: number};
type Line = {
  isWrapped: boolean;
  translateToString(trimRight: boolean, start?: number, end?: number): string;
};
type Screen = {
  type: string;
  length: number;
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

/** For example, a 7-column row and one continuation cell span 8 cells regardless of UTF-16 length. */
export function cellLength({start, end}: Range, columns: number) {
  return (end.y - start.y) * columns + end.x - start.x;
}

function validColumn(x: number, columns: number) {
  return x >= 0 && x < columns;
}

function validRange(range: Range, {cols: columns, buffer}: SelectionTerminal) {
  if (!validColumn(range.start.x, columns)) return false;
  // A drag to the start of a continuation ends at the previous row's
  // right edge. A hard break would include a newline that select() loses.
  if (range.end.x === 0) return range.end.y > range.start.y && continuation(buffer.active, range.end.y);
  if (!validColumn(range.end.x - 1, columns)) return false;
  return cellLength(range, columns) > 0;
}

function continuation(buffer: Screen, row: number) {
  return buffer.getLine(row)?.isWrapped;
}

// A synchronous fit must not allocate a marker for every scrollback row.
// Include the complete wrap chain in the same budget as the selection.
const maxTrackedRows = 1024;

// Anchor whole logical lines even when the selected cells cover only the
// middle of a wrap chain. A missing prefix cannot establish the boundary.
function enclosingRows(buffer: Screen, {start, end}: Range) {
  let first = start.y;
  const lower = Math.max(0, end.y - maxTrackedRows);
  while (first > lower && continuation(buffer, first)) first--;
  let last = end.y;
  const upper = Math.min(buffer.length - 1, first + maxTrackedRows);
  while (last < upper && continuation(buffer, last + 1)) last++;
  if (last - first >= maxTrackedRows) return;
  return {first, last};
}

type Span = {range: Range; columns: number; rows: Line[]};

function selectedCells(line: Line, row: number, {range: {start, end}, columns}: Span) {
  const from = row === start.y ? start.x : 0;
  const to = row === end.y ? end.x : columns;
  const separator = row !== start.y && !line.isWrapped ? '\n' : '';
  return separator + line.translateToString(true, from, to);
}

function readRows(buffer: Screen, range: Range) {
  if (range.start.y < 0 || range.end.y >= buffer.length) return;
  const bounds = enclosingRows(buffer, range);
  if (!bounds) return;
  const {first, last} = bounds;
  const rows = [];
  for (let row = first; row <= last; row++) {
    const line = buffer.getLine(row);
    if (!line) return;
    rows.push(line);
  }
  if (rows[0].isWrapped) return;
  return {first, rows};
}

function recordLine(line: Line) {
  return {wrapped: line.isWrapped, text: line.translateToString(false), trimmed: line.translateToString(true)};
}

// Match xterm's copied text only at the public boundary. Retain raw
// buffer text for the before/after identity checks.
function clipboardText(text: string) {
  return text.replaceAll('\u00A0', ' ');
}

// The public API does not expose column-selection mode. If a rectangle
// produces the same text with different cells, the range is ambiguous.
function ambiguousRectangle({rows, range: {start, end}, columns}: Span, text: string) {
  if (rows.length === 1 || start.x === end.x) return false;
  if (start.x === 0 && end.x === columns) return false;
  const left = Math.min(start.x, end.x);
  const right = Math.max(start.x, end.x);
  const rectangle = rows.map((row) => row.translateToString(true, left, right)).join('\n');
  return clipboardText(rectangle) === clipboardText(text);
}

function linearText(span: Span) {
  return span.rows.map((line, i) => selectedCells(line, span.range.start.y + i, span)).join('');
}

function snapshot(term: SelectionTerminal, range: Range) {
  const block = readRows(term.buffer.active, range);
  if (!block) return;
  const {first, rows} = block;
  const selected = rows.slice(range.start.y - first, range.end.y - first + 1);
  const span = {range, columns: term.cols, rows: selected};
  const text = linearText(span);
  if (ambiguousRectangle(span, text)) return;
  return {first, lines: rows.map((row) => recordLine(row)), text};
}

/** Example: capture(term) pins every physical row enclosing the selected cells. */
export function capture(term: SelectionTerminal) {
  const range = term.getSelectionPosition();
  if (!range || !validRange(range, term)) return;
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return;
  const record = snapshot(term, range);
  if (!record) return;
  const selected = term.getSelection();
  if (clipboardText(record.text) !== selected.replaceAll('\r\n', '\n')) return;
  return {buffer, range, selected, cols: term.cols, rows: term.rows, ...record};
}

export type Saved = NonNullable<ReturnType<typeof capture>>;

function moveRange({start, end}: Range, delta: number) {
  return {start: {x: start.x, y: start.y + delta}, end: {x: end.x, y: end.y + delta}};
}

function matchingRows(saved: Saved, current: Saved['lines'], columns: number) {
  if (current.length !== saved.lines.length) return false;
  // A change in width may change only the unoccupied cells at the right.
  const field = columns === saved.cols ? 'text' : 'trimmed';
  return saved.lines.every((line, index) => {
    const now = current[index];
    return line.wrapped === now.wrapped && line[field] === now[field];
  });
}

function sameRows(term: SelectionTerminal, saved: Saved, first: number) {
  const range = moveRange(saved.range, first - saved.first);
  if (!validRange(range, term)) return;
  const current = snapshot(term, range);
  if (current?.first !== first || current.text !== saved.text) return;
  if (matchingRows(saved, current.lines, term.cols)) return range;
}

function completeRecord({range, lines, text, first}: Saved) {
  if (range.start.x !== 0 || range.start.y !== first) return false;
  if (range.end.y !== first + lines.length - 1) return false;
  if (lines.slice(1).some((line) => !line.wrapped)) return false;
  // Only xterm distinguishes empty padding from a populated space cell.
  // Keep intermediate rows full-width and trim empty cells on the last row.
  return lines.map((line, index) => (index === lines.length - 1 ? line.trimmed : line.text)).join('') === text;
}

// Widening can remove continuation rows and their markers. Only the start
// marker can anchor a complete record that now fits on one physical row.
function singleRecordMatches(term: SelectionTerminal, saved: Saved, target: Range) {
  const current = snapshot(term, target);
  if (current?.lines.length !== 1) return false;
  return current.text === saved.text && current.lines[0].trimmed === saved.text;
}

function unwrappedRecord(term: SelectionTerminal, saved: Saved, first: number) {
  if (term.cols <= saved.cols || first !== saved.first) return;
  if (!completeRecord(saved)) return;
  const length = cellLength(saved.range, saved.cols);
  if (length > term.cols) return;
  const target = {start: saved.range.start, end: {x: length, y: first}};
  if (singleRecordMatches(term, saved, target)) return target;
}

function anchorOf(saved: Saved, markers: Marker[]) {
  if (markers.length !== saved.lines.length) return;
  const first = markers[0].line;
  if (first >= 0) return first;
}

function changedWrapWidth(term: SelectionTerminal, saved: Saved) {
  return term.cols !== saved.cols && saved.lines.some((line) => line.wrapped);
}

function contiguous(markers: Marker[], first: number) {
  return markers.every((marker, index) => marker.line === first + index);
}

/** Example: follow a moved block only when all of its surviving markers still agree. */
export function restoredRange(term: SelectionTerminal, saved: Saved, markers: Marker[]) {
  if (term.buffer.active !== saved.buffer || saved.buffer.type !== 'normal') return;
  const first = anchorOf(saved, markers);
  if (first === undefined) return;
  if (changedWrapWidth(term, saved)) return unwrappedRecord(term, saved, first);
  if (!contiguous(markers, first)) return;
  return sameRows(term, saved, first);
}
