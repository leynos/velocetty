/** @file Verify read-only grid observation and cleanup of failed live captures. */
import {expect, test} from 'bun:test';
import {pinGrid, runCapture} from '../replay/capability-session';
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
