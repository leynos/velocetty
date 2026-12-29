/** @file Verify read-only grid observation and cleanup of failed live captures. */
import {expect, test} from 'bun:test';
import {checkReports, pinGrid, runCapture} from '../replay/capability-session';
import {queryGrid} from '../replay/pty-screens';

test('reading a grid leaves the terminal writer untouched', () => {
  const writes: string[] = [];
  const line = {isWrapped: false, getCell: () => ({getChars: () => 'Z', getWidth: () => 1})};
  const term = {
    cols: 1,
    rows: 1,
    buffer: {active: {baseY: 7, getLine: (row: number) => (row === 7 ? line : undefined)}},
    write: (value: string) => writes.push(value)
  };
  expect(queryGrid(term).visible).toEqual([{y: 0, wrapped: false, cells: [[0, 'Z', 1]]}]);
  expect(writes).toEqual([]);
});

test('failed animation restores the original resize before retaining reports', async () => {
  const sizes: number[][] = [];
  const resize = (cols: number, rows: number) => {
    sizes.push([cols, rows]);
  };
  const term = {resize};
  const events: string[] = [];
  await expect(
    runCapture({
      prepare: async () => pinGrid(term),
      identify: async () => {
        term.resize(90, 30);
      },
      animate: async () => {
        throw new Error('lost frame');
      },
      measure: async () => {
        events.push('measure');
      },
      retain: async () => {
        events.push('retain');
        term.resize(100, 40);
      },
      verify: async () => {
        events.push('verify');
      }
    })
  ).rejects.toThrow('lost frame');
  expect(term.resize).toBe(resize);
  expect(sizes).toEqual([
    [80, 24],
    [80, 24],
    [100, 40]
  ]);
  expect(events).toEqual(['retain']);
});

test('restore an inherited resize method by removing the temporary own method', () => {
  class Terminal {
    readonly sizes: number[][] = [];
    resize(columns: number, rows: number) {
      this.sizes.push([columns, rows]);
    }
  }
  const term = new Terminal();
  const restore = pinGrid(term);
  term.resize(90, 30);
  expect(term.sizes).toEqual([
    [80, 24],
    [80, 24]
  ]);
  restore();
  expect(Object.getOwnPropertyDescriptor(term, 'resize')).toBeUndefined();
  expect(term.resize).toBe(Terminal.prototype.resize);
  term.resize(90, 30);
  expect(term.sizes.at(-1)).toEqual([90, 30]);
});

test('a failed width detector stops verification before the first report read', async () => {
  const reads: string[] = [];
  await expect(
    checkReports('6.0', {
      failed: async () => true,
      read: async (file) => {
        reads.push(file);
        return null;
      }
    })
  ).rejects.toThrow('ucs-detect failed');
  expect(reads).toEqual([]);
});

test('grid omits a blank single cell and keeps the wide glyph and its continuation', () => {
  const cells = [
    {text: '', width: 1},
    {text: '界', width: 2},
    {text: '', width: 0}
  ];
  const line = {
    isWrapped: false,
    getCell: (x: number) => ({getChars: () => cells[x].text, getWidth: () => cells[x].width})
  };
  const grid = queryGrid({cols: 3, rows: 1, buffer: {active: {baseY: 0, getLine: () => line}}});
  expect(grid.visible).toEqual([
    {
      y: 0,
      wrapped: false,
      cells: [
        [1, '界', 2],
        [2, '', 0]
      ]
    }
  ]);
});
