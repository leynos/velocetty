/** @file Exercise independent HiDPI raster and mixed-width cell checks using synthetic data only. */
import {expect, test} from 'bun:test';
import {assertGrid, grid} from '../replay/hidpi/grid';
import {controlDecision, verifyReference} from '../replay/hidpi/decision';
import {changedPixels, digest, doubled, hasImageTile} from '../replay/hidpi/raster';
import {compareText} from '../replay/hidpi/surface';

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
  const corrupted = rows.map((row, i) => (i === 1 ? {...row, text: 'other'} : row));
  expect(() => assertGrid(corrupted)).toThrow('contents');
  rows[6].cells[3][1] = 1;
  expect(() => assertGrid(rows)).toThrow('double-width');
});

test('a changed bitmap, renderer, zoom or parser snapshot cannot stand in for the 1× reference', () => {
  const png = Buffer.from('synthetic');
  const font = {family: 'Adwaita Mono', size: 12};
  const trial = {font, cells: 'same', renderer: 'canvas', zoom: 1.2};
  const reference = {
    window: {scaleFactor: 1, zoom: 1.2},
    pane: {font, renderer: 'canvas'},
    cells: trial.cells,
    deviations: [0, 0],
    frames: [digest(png), digest(png), digest(png)]
  };
  const dom = {...reference, pane: {font, renderer: 'dom'}};
  expect(() => verifyReference(dom, png, {...trial, renderer: 'dom'})).not.toThrow();
  expect(() => verifyReference(dom, png, trial)).toThrow('Mismatched');
  expect(() => verifyReference(reference, png, trial)).not.toThrow();
  expect(() => verifyReference({...reference, deviations: [0, 1]}, png, trial)).toThrow();
  const stale = {...reference, frames: [digest(png), digest(png), digest(Buffer.from('other'))]};
  expect(() => verifyReference(stale, png, trial)).toThrow('capture');
  expect(() => verifyReference(reference, Buffer.from('stale'), trial)).toThrow('capture');
  expect(() => verifyReference({...reference, pane: {renderer: 'canvas'}}, png, trial)).toThrow();
  for (const change of [
    {font: {...font, size: 13}},
    {font: {...font, family: 'Other'}},
    {cells: 'different'},
    {renderer: 'webgl'},
    {zoom: 1}
  ]) {
    expect(() => verifyReference(reference, png, {...trial, ...change})).toThrow('Mismatched');
  }
  expect(() => verifyReference({...reference, window: {scaleFactor: 2, zoom: 1.2}}, png, trial)).toThrow();
});

for (const dpr of [1, 1.25, 2]) {
  test(`SIXEL requires all four alternating colour blocks at row ten at DPR ${dpr}`, () => {
    const pane = {dpr, terminal: {x: 4, y: 2}, cssCell: {height: 12}};
    const frame = {width: 80, height: 260, data: Buffer.alloc(80 * 260 * 4)};
    const paint = (swapped: boolean, offset: number) => {
      frame.data.fill(0);
      for (let y = 0; y < 12 * dpr; y++) {
        for (let x = 0; x < 24 * dpr; x++) {
          const left = x < 12 * dpr;
          const top = y < 6 * dpr;
          const orange = left === top;
          const pixel = (Math.round(110 * dpr) + y) * frame.width + 4 * dpr + x + offset;
          frame.data.set(orange === swapped ? [255, 153, 0, 255] : [0, 153, 255, 255], pixel * 4);
        }
      }
    };
    paint(true, 0);
    expect(hasImageTile(frame, pane)).toBe(false);
    paint(false, 20);
    expect(hasImageTile(frame, pane)).toBe(false);
    paint(false, 0);
    expect(hasImageTile(frame, pane)).toBe(true);
    for (const [x, y] of [
      [4, 3],
      [16, 3],
      [4, 9],
      [16, 9]
    ] as const) {
      const column = Math.floor((pane.terminal.x + x) * dpr);
      const row = Math.floor((pane.terminal.y + 9 * pane.cssCell.height + y) * dpr);
      const pixel = (row * frame.width + column) * 4;
      frame.data.fill(0, pixel, pixel + 4);
      expect(hasImageTile(frame, pane)).toBe(false);
      paint(false, 0);
    }
    frame.data.fill(0, Math.round(116 * dpr) * frame.width * 4);
    expect(hasImageTile(frame, pane)).toBe(false);
  });
}

test('chrome and a shifted doubled grid cannot masquerade as higher-resolution terminal text', () => {
  const pane = {dpr: 2, terminal: {x: 0, y: 2, width: 12, height: 14}};
  const source = Buffer.alloc(12 * 16 * 4);
  for (let i = 0; i < source.length; i += 4) source.writeUInt32LE(i, i);
  const enlarged = doubled({width: 12, height: 16, data: source});
  const trial = {...enlarged, data: Buffer.from(enlarged.data)};
  trial.data.fill(255, 0, 4 * 24 * 4);
  expect(compareText(trial, enlarged, pane)).toMatchObject({changed: 0, mixed: 0});
  trial.data.copyWithin(4, 0);
  const shifted = compareText(trial, enlarged, pane);
  expect(shifted.changed).toBeGreaterThan(0);
  expect(shifted.mixed).toBe(0);
  trial.data.writeUInt32LE(12_345, 4 * (24 * 10 + 8));
  const overlay = compareText(trial, enlarged, pane);
  expect(overlay.mixed).toBeGreaterThan(0);
  expect(controlDecision([0, 0], overlay).control?.rejected).toBe(false);
  for (let offset = 0; offset < trial.data.length; offset += 4) trial.data.writeUInt32LE(offset, offset);
  expect(controlDecision([0, 0], compareText(trial, enlarged, pane)).control?.rejected).toBe(true);
});

test('the first eight text rows exclude a lower image pixel', () => {
  const pane = {dpr: 2, terminal: {x: 0, y: 2, width: 12, height: 14}};
  const enlarged = doubled({width: 12, height: 16, data: Buffer.alloc(12 * 16 * 4)});
  const trial = {...enlarged, data: Buffer.from(enlarged.data)};
  trial.data[4 * (24 * 20 + 3)] = 1;
  expect(compareText(trial, enlarged, pane).changed).toBe(0);
  trial.data[4 * (24 * 19 + 3)] = 1;
  expect(compareText(trial, enlarged, pane).changed).toBe(1);
});
