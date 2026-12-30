/**
 * @file Exercise capability-session.ts with an in-memory terminal and report reader.
 * These tests check the read-only grid query in pty-screens.ts, resize restoration
 * after failed captures and the reports passed to width-policy.ts.
 */
import {expect, test} from 'bun:test';
import {checkReports, pinGrid, runCapture} from '../replay/capability-session';
import baseline from '../replay/cursor-5.3.json';
import widths from '../replay/widths-5.3.json';
import samples from '../replay/width-samples.json';
import type {JsonValue} from '../replay/filmstrip';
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

const reports = ['cursor.json', 'widths.json', 'samples.json'];

function captureReports(reads: string[], invalid?: string) {
  return checkReports('5.3', {
    failed: async () => false,
    read: async (file): Promise<JsonValue> => {
      reads.push(file);
      if (file === invalid) return null;
      if (file === 'cursor.json') return {'0': baseline, '120': baseline, '960': baseline};
      if (file === 'widths.json')
        return {
          width: 80,
          height: 24,
          ucs_detect_version: '2.3.13',
          wcwidth_version: '0.9.6',
          test_results: widths
        };
      if (file === 'samples.json')
        return samples.map(([category, input, width, advance]) => [category, input, width, advance, 0]);
      throw new Error(`Unexpected report ${file}`);
    }
  });
}

test('a successful 5.3 capture checks cursor, detector summary and individual samples in order', async () => {
  const reads: string[] = [];
  await captureReports(reads);
  expect(reads).toEqual(reports);
});

for (const [index, invalid] of reports.entries()) {
  test(`an invalid ${invalid} stops verification at that report`, async () => {
    const reads: string[] = [];
    await expect(captureReports(reads, invalid)).rejects.toThrow();
    expect(reads).toEqual(reports.slice(0, index + 1));
  });
}
