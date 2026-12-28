/** @file Exercise independent HiDPI raster and mixed-width cell checks using synthetic data only. */
import {expect, test} from 'bun:test';
import {assertGrid, grid} from '../replay/hidpi/grid';
import {changedPixels, digest, doubled, hasImageTile, verifyReference} from '../replay/hidpi/raster';

test('a deliberately enlarged bitmap repeats each source pixel across a two-by-two tile', () => {
  const black = [0, 0, 0, 255];
  const white = [255, 255, 255, 255];
  const one = {width: 2, height: 1, data: Buffer.from([...black, ...white])};
  const enlarged = doubled(one);
  const row = [...black, ...black, ...white, ...white];
  expect(enlarged).toEqual({width: 4, height: 2, data: Buffer.from([...row, ...row])});
  const native = {...enlarged, data: Buffer.from(enlarged.data)};
  native.data.set(white, 4);
  expect(changedPixels(native, native)).toBe(0);
  expect(changedPixels(native, enlarged)).toBe(1);
  expect(() => changedPixels(native, one)).toThrow('dimensions');
  expect(() => changedPixels(native, {...native, data: Buffer.alloc(2)})).toThrow('length');
});

test('the grid oracle rejects a missing sentinel or damaged continuation cell even if the picture is unchanged', () => {
  const lines = grid.toString().split('\x1B[10;1H')[0].slice('\x1B[?25l\x1B[2J\x1B[H'.length).split('\r\n');
  const rows: {text: string; cells: (string | number)[][]}[] = Array.from({length: 14}, (_, i) => ({
    text: lines[i] ?? '',
    cells: []
  }));
  rows[7].text = 'red green blue normal';
  rows[6].cells = [
    ['e\u0301', 1],
    [' ', 1],
    ['界', 2],
    ['', 0]
  ];
  expect(() => assertGrid(rows)).toThrow('contents');
  rows[13].text = 'HIDPI-END';
  expect(() => assertGrid(rows)).not.toThrow();
  rows[6].cells[3][1] = 1;
  expect(() => assertGrid(rows)).toThrow('double-width');
});

test('a changed bitmap, renderer, zoom or parser snapshot cannot stand in for the 1× reference', () => {
  const png = Buffer.from('synthetic');
  const trial = {cells: 'same', renderer: 'canvas', zoom: 1.2};
  const reference = {
    window: {scaleFactor: 1, zoom: 1.2},
    pane: {renderer: 'canvas'},
    cells: trial.cells,
    frames: [digest(png), digest(png), digest(png)]
  };
  expect(() => verifyReference(reference, png, trial)).not.toThrow();
  expect(() => verifyReference(reference, Buffer.from('stale'), trial)).toThrow('capture');
  for (const change of [{cells: 'different'}, {renderer: 'webgl'}, {zoom: 1}]) {
    expect(() => verifyReference(reference, png, {...trial, ...change})).toThrow('Mismatched');
  }
  expect(() => verifyReference({...reference, window: {scaleFactor: 2, zoom: 1.2}}, png, trial)).toThrow();
});

test('a frame without the completed two-colour SIXEL layer cannot establish the baseline', () => {
  const data = Buffer.from([255, 153, 0, 255, 0, 0, 0, 255]);
  const frame = {width: 2, height: 1, data};
  expect(hasImageTile(frame)).toBe(false);
  data.set([0, 153, 255, 255], 4);
  expect(hasImageTile(frame)).toBe(true);
});
