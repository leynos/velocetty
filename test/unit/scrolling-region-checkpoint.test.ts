/**
 * @file Exercise the checkpoint comparison without a display server.
 * The same functions turn Electron snapshots into scrolling-region reports.
 */
import {guardHashes, scaledScreen, inkGroups, measureVisualRows} from '../replay/scrolling-region/pixels';
import {expect, test} from 'bun:test';
import {buildScrollingRegionTrace, geometry} from '../replay/scrolling-region/oracle';
import {attributeDifferences} from '../replay/scrolling-region/attributes';
import {changedGuards, compareCheckpoint, observedFrame} from '../replay/scrolling-region/checkpoint';

const setup = buildScrollingRegionTrace()[0];
const reference = {0: 'unchanged', 7: 'bottom'};

test('row measurements coalesce contiguous ink, ignore isolated gaps in the median and reject empty screens', () => {
  expect(inkGroups([false, true, true, false, true])).toEqual([
    {start: 1, end: 2},
    {start: 4, end: 4}
  ]);
  const ink = Array.from({length: 32}, (_, y) => [2, 3, 7, 12, 17, 28].includes(y));
  expect(measureVisualRows(ink)).toEqual({firstTextTop: 2, stride: 5, textHeight: 2});
  expect(() => measureVisualRows([true, false, true])).toThrow('four text rows');
});

const line = (colour: number, bold: number) => ({text: '03', cells: [['0', 1, colour, -1, bold]]});

test('red bold detection uses the visible window and excludes red-only and bold-only cells', () => {
  const state = {cursor: [2, 1], scrollback: 1, lines: [line(1, 1), line(1, 0), line(0, 1), line(1, 1)]};
  expect(observedFrame(state)).toEqual({
    cursor: [2, 1],
    scrollback: 1,
    storedRows: ['03'],
    rows: ['03', '03', '03'],
    redBoldRow: 2
  });
  expect(observedFrame({...state, lines: state.lines.slice(0, 3)}).redBoldRow).toBeNull();
});

test('guard comparisons reject changes relative to the matching baseline', () => {
  expect(changedGuards({0: 'unchanged'}, reference)).toEqual([]);
  expect(changedGuards(reference, {...reference, 7: 'previous'})).toEqual(['guard row 8 changed in the picture']);
  expect(changedGuards({0: 'stale'}, reference)).toEqual(['guard row 1 changed in the picture']);
});

test('a stale picture fails even when the terminal state and delivered input match', () => {
  const options = {
    step: {...setup, id: 'also-setup', baseline: false},
    terminal: {
      actual: setup.expected,
      columns: geometry.columns,
      rows: geometry.rows,
      observedBytes: Buffer.from(setup.bytes),
      delivered: Buffer.from(setup.bytes)
    },
    guardBaseline: reference,
    guards: reference
  };
  expect(compareCheckpoint(options)).toEqual([]);
  const stale = {...options, guards: {0: 'stale'}};
  expect(compareCheckpoint(stale)).toEqual(['guard row 1 changed in the picture']);
  expect(compareCheckpoint({...stale, step: setup})).toEqual([]);
  expect(
    compareCheckpoint({...options, terminal: {...options.terminal, columns: 13, observedBytes: Buffer.alloc(0)}})
  ).toEqual(['terminal geometry changed to 13x8', 'delivered bytes differ from the fixture prefix']);
});

test('device pixels cover the last scanline of the bottom guard even at 1.2 zoom', () => {
  expect(scaledScreen({x: 14, y: 46, width: 100, height: 140}, 1.2)).toEqual({x: 17, y: 55, width: 120, height: 168});
  const metrics = {stride: 3, firstTextTop: 1, textHeight: 1};
  const rgba = Array.from({length: 24 * 4}, () => 0);
  const pixels = {width: 1, height: 24, rgba};
  const baseline = guardHashes(pixels, [0, 7], metrics);
  rgba[rgba.length - 4] = 255;
  expect(changedGuards(guardHashes(pixels, [0, 7], metrics), baseline)).toEqual(['guard row 8 changed in the picture']);
  expect(() => guardHashes({...pixels, height: 21, rgba: rgba.slice(0, 84)}, [7], metrics)).toThrow('Incomplete');
});

test('both red bold digits use palette mode and all other cells have default attributes', () => {
  const lines = setup.expected.rows.map((text, row) => ({
    text,
    cells: Array.from({length: geometry.columns}, (_, column) =>
      row === 2 && column < 2
        ? [text[column], 1, 1, -1, 1, 0, 0, 0, 16_777_216, 0, 0, 0, 0, 0, 0]
        : [text[column] ?? '', 1, -1, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    )
  }));
  const state = {lines, cursor: [0, 1], scrollback: 0};
  expect(attributeDifferences(state, setup.expected)).toEqual([]);
  lines[2].cells[1][8] = 0;
  lines[7].cells[11][5] = 1;
  expect(attributeDifferences(state, setup.expected)).toEqual([
    expect.stringContaining('row 3, column 2'),
    expect.stringContaining('row 8, column 12')
  ]);
});
