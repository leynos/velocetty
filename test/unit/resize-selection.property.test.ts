/**
 * @file Generate terminal selections, marker moves and resize failures for resizeWithSelection.
 * The fake terminal reads back cells independently of the guard's snapshot and span calculation.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {resizeWithSelection} from '../../lib/utils/resize-selection';
import {cellLength} from '../../lib/utils/resize-selection-record';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const options = {seed: 456_463, numRuns: fastCheckRunCount()};
const width = fc.integer({min: 3, max: 12});
const grid = width.chain((cols) => {
  const text = fc.array(fc.constantFrom('q', '7', 'x', 'A'), {minLength: cols, maxLength: cols}).map((s) => s.join(''));
  const lines = fc.array(fc.record({text, wrapped: fc.boolean()}), {minLength: 2, maxLength: 6});
  return fc.record({cols: fc.constant(cols), lines, shift: fc.integer({min: -2, max: 2})});
});
type Grid = {cols: number; lines: {text: string; wrapped: boolean}[]; shift: number};
type Range = Parameters<typeof cellLength>[0];
type Failure = 'none' | 'missing' | 'disposed' | 'gap';
const origin = 3;

const selection = grid.chain((input) => {
  const last = input.cols * input.lines.length - 1;
  const cell = fc.integer({min: 0, max: last});
  return fc.tuple(cell, cell).map(([left, right]) => {
    const first = Math.min(left, right);
    const final = Math.max(left, right);
    return {
      input,
      range: {
        start: {x: first % input.cols, y: origin + Math.floor(first / input.cols)},
        end: {x: (final % input.cols) + 1, y: origin + Math.floor(final / input.cols)}
      }
    };
  });
});

function marker(line: number) {
  return {
    line,
    releases: 0,
    dispose() {
      this.releases++;
    }
  };
}

function fixture(input: Grid, range: Range, failure: Failure = 'none') {
  let top = origin;
  let columns = input.cols;
  const markers: ReturnType<typeof marker>[] = [];
  const calls: {x: number; y: number; length: number; text: string}[] = [];
  const getLine = (row: number) => {
    const line = input.lines.at(row - top);
    if (!line || row < top) return;
    return {
      isWrapped: row > top && line.wrapped,
      translateToString(trim: boolean, start = 0, end = columns) {
        const visible = line.text.slice(0, columns);
        return (trim ? visible : visible.padEnd(columns)).slice(start, end);
      }
    };
  };
  const read = (x: number, y: number, count: number) => {
    let result = '';
    for (let i = 0; i < count; i++) {
      const col = (x + i) % columns;
      const line = getLine(y + Math.floor((x + i) / columns));
      if (!line) throw new Error('Restoration ran outside the captured rows');
      const crossedRow = i > 0 && col === 0;
      if (crossedRow && !line.isWrapped) result += '\n';
      result += line.translateToString(true, col, col + 1);
    }
    return result;
  };
  const initial = read(
    range.start.x,
    range.start.y,
    (range.end.y - range.start.y) * columns + range.end.x - range.start.x
  );
  let selected = initial;
  const term = {
    rows: 12,
    cols: columns,
    buffer: {
      active: {
        type: 'normal',
        baseY: 0,
        cursorY: 0,
        get length() {
          return top + input.lines.length;
        },
        getLine
      }
    },
    getSelectionPosition: () => range,
    getSelection: () => selected,
    hasSelection: () => Boolean(selected),
    registerMarker: (row: number) => {
      if (failure === 'missing' && markers.length === 1) return;
      const handle = marker(row);
      markers.push(handle);
      return handle;
    },
    clearSelection: () => {
      selected = '';
    },
    select: (x: number, y: number, length: number) => {
      selected = read(x, y, length);
      calls.push({x, y, length, text: selected});
    }
  };
  const resize = (nextWidth: number) => {
    columns = nextWidth;
    term.cols = nextWidth;
    term.rows++;
    top += input.shift;
    selected = '';
    for (const handle of markers) handle.line += input.shift;
    if (failure === 'disposed') markers[1].line = -1;
    if (failure === 'gap') markers[1].line++;
  };
  return {term, initial, calls, markers, resize};
}

test('restoration follows contiguous markers and reads back exactly the saved cells', () => {
  fc.assert(
    fc.property(selection, width, fc.boolean(), ({input, range}, proposed, preserveWidth) => {
      const f = fixture(input, range);
      const columns = preserveWidth ? input.cols : proposed;
      resizeWithSelection(f.term, () => f.resize(columns));
      if (columns === input.cols) expect(f.calls).toHaveLength(1);
      for (const call of f.calls) {
        expect(call).toEqual({
          x: range.start.x,
          y: range.start.y + input.shift,
          length: cellLength(range, columns),
          text: f.initial
        });
        expect(f.term.getSelection()).toBe(f.initial);
      }
      expect(f.markers.every((m) => m.releases === 1)).toBe(true);
    }),
    options
  );
});

function spanningRange(input: Grid) {
  return {start: {x: 1, y: origin}, end: {x: 1, y: origin + input.lines.length - 1}};
}

test('missing, disposed or separated markers prevent restoration of a multi-row block', () => {
  fc.assert(
    fc.property(grid, fc.constantFrom('missing', 'disposed', 'gap'), (input, fault) => {
      const f = fixture(input, spanningRange(input), fault);
      resizeWithSelection(f.term, () => f.resize(input.cols));
      expect(f.calls).toHaveLength(0);
      expect(f.markers).toHaveLength(fault === 'missing' ? 1 : input.lines.length);
      expect(f.markers.every((m) => m.releases === 1)).toBe(true);
    }),
    options
  );
});

test('a failed fit releases every registered marker', () => {
  fc.assert(
    fc.property(grid, (input) => {
      const f = fixture(input, spanningRange(input));
      expect(() =>
        resizeWithSelection(f.term, () => {
          throw new Error('fit');
        })
      ).toThrow('fit');
      expect(f.markers).toHaveLength(input.lines.length);
      expect(f.markers.every((m) => m.releases === 1)).toBe(true);
    }),
    options
  );
});

test('a narrower rectangle yielding the same text never becomes a linear selection', () => {
  fc.assert(
    fc.property(grid, (input) => {
      const right = input.cols - 1;
      const lines = input.lines.map(({text}) => ({text: text.slice(0, right), wrapped: false}));
      const range = spanningRange(input);
      range.start.x = 0;
      range.end.x = right;
      const f = fixture({...input, lines}, range);
      resizeWithSelection(f.term, () => f.resize(input.cols));
      expect(f.initial).toBe(lines.map((line) => line.text).join('\n'));
      expect(f.calls).toHaveLength(0);
      expect(f.markers).toHaveLength(0);
    }),
    options
  );
});
