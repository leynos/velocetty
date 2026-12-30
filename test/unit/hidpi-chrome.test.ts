/** @file Validate native-pixel crop boundaries and calibrate synthetic title damage. */
import {readFile} from 'node:fs/promises';
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {calibrateTitle, crop, physicalCrop} from '../replay/hidpi/chrome-raster';
import {assertTitleStyle} from '../replay/hidpi/chrome-title';
import {loadTitleReference} from '../replay/hidpi/chrome-reference';
import {doubled} from '../replay/hidpi/raster';

function strip(...values: number[]) {
  return {width: values.length, height: 1, data: Buffer.from(values.flatMap((value) => [value, value, value, 255]))};
}

test('fractional crops round absolute edges before subtracting them', () => {
  // Edges round from (0.75, 0.375) and (2.25, 2.625) to (1, 0) and (2, 3).
  // Rounding the dimensions alone would instead give a 2 by 2 crop.
  expect(physicalCrop({x: 0.5, y: 0.25, width: 1, height: 1.5}, 1.5)).toEqual({
    x: 1,
    y: 0,
    width: 1,
    height: 3
  });
});

test('fractional device scales keep adjacent CSS regions contiguous', () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.5]) {
    const a = physicalCrop({x: 1, y: 1, width: 11, height: 16}, scale * 1.2);
    const b = physicalCrop({x: 12, y: 1, width: 5, height: 16}, scale * 1.2);
    expect(a.x + a.width).toEqual(b.x);
    expect(a.height).toEqual(b.height);
  }
});

test('physical crops preserve exact pixels and refuse clipping', () => {
  const frame = doubled(strip(0, 127, 255));
  const box = {x: 1, y: 1, width: 3, height: 1};
  expect(crop(frame, box)).toEqual(strip(0, 127, 127));
  for (const x of [-1, 4, Number.NaN, 0.5]) expect(() => crop(frame, {...box, x})).toThrow();
});

test('a blurred edge or enlarged bitmap fails even at the expected dimensions', () => {
  const source = strip(0, 32, 255, 255);
  const native = {...source, height: 2, data: Buffer.concat([source.data, source.data])};
  const check = calibrateTitle([native, native, native]);
  expect(check.compare(native).accepted).toBe(true);
  const blurred = doubled(strip(52, 168));
  expect(() => calibrateTitle([blurred, blurred, blurred], native)).toThrow('pinned title');
  expect(calibrateTitle([native, native, native], native).tolerance).toBe(0);
  const result = check.compare(blurred);
  expect(result.accepted).toBe(false);
  expect(result.strength).toBeLessThan(Math.min(...check.edges));
  const enlarged = doubled(strip(0, 255));
  expect(check.compare(enlarged).accepted).toBe(false);
});

test('missing, mismatched or moving references cannot certify a comparison', () => {
  const empty = strip(0, 0);
  const title = strip(0, 255);
  expect(() => calibrateTitle([empty, empty, empty])).toThrow('Missing');
  expect(() => calibrateTitle([title, title, strip(0)])).toThrow('dimensions');
  expect(() => calibrateTitle([title, title, strip(255, 0)])).toThrow('Unstable');
});

test('adjacent fractional CSS boxes share both physical edges', () => {
  const length = fc.integer({min: 0, max: 8192}).map((units) => units / 8);
  const scales = fc.integer({min: 100, max: 250}).map((percent) => percent / 100);
  fc.assert(
    fc.property(fc.record({x: length, y: length, width: length, height: length}), scales, (box, dpr) => {
      const first = physicalCrop(box, dpr);
      const next = physicalCrop({...box, x: box.x + box.width, y: box.y + box.height}, dpr);
      expect(first.x + first.width).toBe(next.x);
      expect(first.y + first.height).toBe(next.y);
      for (const rect of [first, next]) {
        expect(rect.width).toBeGreaterThanOrEqual(0);
        expect(rect.height).toBeGreaterThanOrEqual(0);
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('a stable title still needs the expected CSS size independently of device scale', () => {
  const style = {ancestors: [], font: 'DejaVu Sans', size: '12px'};
  expect(() => assertTitleStyle(style)).not.toThrow();
  expect(() => assertTitleStyle({...style, size: '13px'})).toThrow('12px');
  expect(() => assertTitleStyle({...style, font: 'monospace'})).toThrow('font');
  expect(() => assertTitleStyle({...style, ancestors: [{filter: 'blur(1px)', transform: 'none', zoom: '1'}]})).toThrow(
    'ancestors'
  );
});

const setup = {
  electron: '45.2.1',
  zoom: 1.2,
  fixtureId: '199e617fa834a9ef2bc75e04fac656cb70cc1446fc8740ac2a7a5e4324f056f5'
};

test('each supported display scale has a verified independent native-size title', async () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.5]) {
    const png = await loadTitleReference(scale, setup);
    expect(png.toString('ascii', 12, 16)).toBe('IHDR');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([280 * scale, 28 * scale]);
  }
});

test('missing calibration or a different rendering setup cannot silently certify a title', async () => {
  await expect(loadTitleReference(1.4, setup)).rejects.toThrow('No calibrated title reference');
  for (const change of [{electron: '46.0.0'}, {zoom: 1.25}, {fixtureId: 'other'}]) {
    await expect(loadTitleReference(2, {...setup, ...change})).rejects.toThrow();
  }
});

test('a valid 2× PNG with the right dimensions and a different digest cannot replace the title', async () => {
  const blurred = await readFile(new URL('../../docs/evidence/hidpi-chrome/blurred-title.png', import.meta.url));
  const original = await loadTitleReference(2, setup);
  // The committed blur control has the same PNG signature and complete IHDR chunk.
  expect(blurred.subarray(0, 33)).toEqual(original.subarray(0, 33));
  expect(blurred).not.toEqual(original);
  await expect(loadTitleReference(2, setup, async () => blurred)).rejects.toThrow('Changed title reference');
});
