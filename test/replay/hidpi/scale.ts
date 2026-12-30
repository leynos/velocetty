/** @file Validate physical terminal geometry and compare unchanged cells across a scale cycle. */
import {changedPixels, type Pixels} from './raster';

type Size = {width: number; height: number};
type Surface = {layer: string; css: Size; backing: Size; offset?: {x: number; y: number}};
type Pane = {
  terminal: Size;
  dpr: number;
  renderer: string;
  canvases: Surface[];
  drawingBuffers: Size[];
};

function deviceSize(css: Size, dpr: number): Size {
  return {width: Math.round(css.width * dpr), height: Math.round(css.height * dpr)};
}

function matches(measured: Size, expected: Size, tolerance: number) {
  const delta = Math.max(Math.abs(measured.width - expected.width), Math.abs(measured.height - expected.height));
  return delta <= tolerance;
}

function aligned({offset}: Surface) {
  if (!offset) return false;
  return Math.max(Math.abs(offset.x), Math.abs(offset.y)) <= 1;
}

function positiveDimension(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}

function textCanvas(pane: Pane) {
  if (pane.renderer !== 'webgl' && pane.renderer !== 'canvas') throw new Error('Unknown terminal renderer');
  const layer = pane.renderer === 'webgl' ? '' : 'xterm-text-layer';
  const surface = pane.canvases.find((candidate) => candidate.layer === layer);
  if (!surface || !matches(surface.css, pane.terminal, 1)) throw new Error('Missing or displaced text canvas');
  return surface;
}

function textBacking(pane: Pane, expected: Size, tolerance: number) {
  if (pane.renderer === 'dom') return expected;
  const surface = textCanvas(pane);
  if (!matches(surface.backing, expected, tolerance))
    throw new Error('Terminal backing pixels do not match the displayed grid');
  if (pane.renderer === 'webgl' && !matches(pane.drawingBuffers[0], surface.backing, 0))
    throw new Error('WebGL drawing buffer differs from canvas dimensions');
  return surface.backing;
}

function nativeImage(pane: Pane, expected: Size, tolerance: number) {
  const image = pane.canvases.find((candidate) => candidate.layer === 'xterm-image-layer');
  if (!image) return null;
  if (!aligned(image)) return false;
  if (!matches(image.css, pane.terminal, 1)) return false;
  return (
    matches(image.backing, expected, tolerance) && matches(image.backing, deviceSize(image.css, pane.dpr), tolerance)
  );
}

/** Example: measureScale(pane, grid) checks one mounted pane after layout settles. */
export function measureScale(pane: Pane, grid: {columns: number; rows: number}) {
  const expected = deviceSize(pane.terminal, pane.dpr);
  if (![expected.width, expected.height, grid.columns, grid.rows].every((value) => positiveDimension(value)))
    throw new Error('Empty terminal geometry');
  if (pane.drawingBuffers.length !== Number(pane.renderer === 'webgl'))
    throw new Error('Expected exactly one live drawing buffer for WebGL and none for fallback');
  // xterm rounds the complete CSS viewport. Allow half a CSS pixel plus one
  // device pixel for the DOM measurement, never a rounding error per cell.
  const tolerance = Math.ceil(pane.dpr / 2 + 1);
  const viewport = textBacking(pane, expected, tolerance);
  return {
    expected,
    viewport,
    measuredBacking: pane.renderer !== 'dom',
    deviceCell: {width: viewport.width / grid.columns, height: viewport.height / grid.rows},
    imageNative: nativeImage(pane, expected, tolerance)
  };
}

/** Example: proveTurnover(reference, repeat, previousScale, 0) rejects a replayed glyph raster. */
export function proveTurnover(reference: Pixels, repeat: Pixels, previousScale: Pixels, tolerance: number) {
  const changed = changedPixels(reference, repeat);
  const stale = changedPixels(reference, previousScale);
  if (changed > tolerance) throw new Error(`Unchanged glyphs changed on return (${changed} pixels)`);
  if (stale <= tolerance) throw new Error('Accepted a stale glyph raster');
  return {changed, stale};
}
