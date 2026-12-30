/** @file Reproduce partial dashboard painting without combining separate observations. */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {Surface} from '../replay/four-pane/captures';
import {matchingProgressGlyphs, referenceProgress} from '../replay/four-pane/dashboard-glyphs';
import {waitForSlide} from '../replay/four-pane/interaction';

function sequence(frames: {elapsed: number; observed: boolean; cells: number[]}[]) {
  let index = 0;
  return waitForSlide(
    async () => {
      const frame = frames.at(index);
      if (!frame) throw new Error('Unexpected extra dashboard capture');
      return frame;
    },
    async () => {
      index++;
    }
  );
}

test('a complete later frame retains its actual latency and the partial first attempt', async () => {
  const {frame, attempts} = await sequence([
    {elapsed: 70, observed: false, cells: [31]},
    {elapsed: 144, observed: true, cells: [31, 32]}
  ]);
  expect(attempts).toEqual([
    {elapsed: 70, observed: false},
    {elapsed: 144, observed: true}
  ]);
  expect(frame.cells).toEqual([31, 32]);
  expect(frame.elapsed).toBe(144);
});

test('partial frames remain incomplete even when their union covers every cell', async () => {
  const {frame} = await sequence([
    {elapsed: 70, observed: false, cells: [31]},
    {elapsed: 900, observed: false, cells: [32]}
  ]);
  expect(frame.observed).toBe(false);
  expect(frame.cells).toEqual([32]);
});

test('a concurrent reference matches only the same column, dimensions and visible glyph', () => {
  const expected = Buffer.from([255, 255, 255, 255, 0, 0, 0, 0]).toString('base64');
  const blank = Buffer.from([0, 0, 0, 255, 0, 0, 0, 255]).toString('base64');
  const ink = Buffer.from([255, 255, 255, 255, 0, 0, 0, 255]).toString('base64');
  const cell = {pane: 3, row: 9, column: 21, glyph: '▌', width: 2, height: 1, expected, alternatives: []};
  const reference = {pane: 3, valid: true as const, cells: [cell]};
  const sample = {column: 21, width: 2, height: 1, before: blank, after: ink};
  expect(matchingProgressGlyphs([reference], [sample])).toEqual([21]);
  for (const mismatch of [{column: 22}, {width: 1, height: 2}, {after: blank}]) {
    expect(matchingProgressGlyphs([reference], [{...sample, ...mismatch}])).toEqual([]);
  }
  expect(matchingProgressGlyphs([{pane: 3, valid: false, reason: 'Marker moved'}], [sample])).toEqual([]);
});

test('cropped dashboard references use the visible columns and the original grid', async () => {
  const header = Buffer.from('89504e470d0a1a0a0000000d49484452000002830000001a', 'hex');
  const banner = {
    area: {x: 5, y: 30, width: 320, height: 13},
    columns: 50,
    rows: 24,
    screenWidth: 400,
    screenHeight: 312,
    uid: 'dashboard',
    generation: 8,
    sliding: true,
    progressCells: [12, 13],
    progressGlyphs: [
      {column: 12, glyph: '▌'},
      {column: 13, glyph: '▉'}
    ]
  };
  let requests: unknown;
  const surface = z
    .custom<Surface>(() => true)
    .parse({
      page: {
        evaluate: async (_query: unknown, input: unknown) => {
          requests = input;
          return [];
        }
      }
    });
  await referenceProgress(surface, banner, header);
  // 643 pixels span 40 visible columns. Cell 13 crosses an extra pixel.
  const common = {pane: 3, workload: 'dashboard', uid: 'dashboard', generation: 8, columns: 50, rows: 24, row: 9};
  expect(requests).toEqual([
    {probe: {...common, column: 12, marker: '▌'}, width: 800, height: 624, screenHeight: 312},
    {probe: {...common, column: 13, marker: '▉'}, width: 850, height: 624, screenHeight: 312}
  ]);
});
