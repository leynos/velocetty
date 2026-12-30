/** @file Keep per-pane raster checks independent from terminal state and requested zoom. */
import {expect, test} from 'bun:test';
import {measureScale, proveTurnover} from '../replay/hidpi/scale';

const grid = {columns: 46, rows: 14};
const terminal = {width: 632, height: 227};
const backing = {width: 1516, height: 545};
const canvas = {layer: 'xterm-text-layer', css: terminal, backing};
const pane = {terminal, dpr: 2.4, renderer: 'canvas', canvases: [canvas], drawingBuffers: []};

test('fractional cell rounding is local to the viewport and separate from the image add-on', () => {
  const image = {...canvas, layer: 'xterm-image-layer', offset: {x: 0, y: 0}, backing: terminal};
  const sample = measureScale({...pane, canvases: [canvas, image]}, grid);
  expect(sample.deviceCell).toEqual({width: 1516 / 46, height: 545 / 14});
  expect(sample.imageNative).toBe(false);
  const native = {...image, backing: {width: 1517, height: 545}};
  expect(measureScale({...pane, canvases: [canvas, native]}, grid).imageNative).toBe(true);
  expect(sample.viewport).toEqual(backing);
});

test('CSS enlargement and a stale drawing buffer fail even when the canvas attributes match', () => {
  const displaced = {...canvas, css: {...terminal, width: terminal.width + 2}};
  expect(() => measureScale({...pane, canvases: [displaced]}, grid)).toThrow('displaced text canvas');
  const stale = {...canvas, backing: terminal};
  expect(() => measureScale({...pane, canvases: [stale]}, grid)).toThrow('backing');
  const webgl = {...pane, renderer: 'webgl', canvases: [{...canvas, layer: ''}]};
  expect(() => measureScale({...webgl, drawingBuffers: [terminal]}, grid)).toThrow('drawing buffer');
  expect(() => measureScale({...webgl, drawingBuffers: [backing, backing]}, grid)).toThrow('one');
  expect(measureScale({...webgl, drawingBuffers: [backing]}, grid).viewport).toEqual(backing);
});

test('DOM reports estimated device pixels without inventing a text canvas', () => {
  const sample = measureScale({...pane, renderer: 'dom', canvases: []}, grid);
  expect(sample.viewport).toEqual({width: 1517, height: 545});
  expect(sample.measuredBacking).toBe(false);
  expect(() => measureScale({...pane, renderer: 'unconfirmed'}, grid)).toThrow('renderer');
});

const crop = (value: number) => ({width: 1, height: 1, data: Buffer.alloc(4, value)});

test('a stale crop fails even if the new atlas has the expected dimensions', () => {
  expect(proveTurnover(crop(1), crop(1), crop(2), 0)).toEqual({changed: 0, stale: 1});
  expect(() => proveTurnover(crop(1), crop(2), crop(2), 0)).toThrow('changed');
  expect(() => proveTurnover(crop(1), crop(1), crop(1), 0)).toThrow('stale');
});

test('native image pixels must cover the same viewport and origin as the terminal', () => {
  const image = {...canvas, layer: 'xterm-image-layer', offset: {x: 0, y: 0}};
  for (const displaced of [
    {...image, css: {...terminal, width: 316}, backing: {...backing, width: 758}},
    {...image, offset: {x: 2, y: 0}},
    {...image, offset: {x: 0, y: -2}}
  ]) {
    expect(measureScale({...pane, canvases: [canvas, displaced]}, grid).imageNative).toBe(false);
  }
});
