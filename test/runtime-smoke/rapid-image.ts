/**
 * @file Verify known rapid-trace glyphs in decoded terminal screenshots.
 * This image oracle rejects empty or stale presentation even when parser state
 * matches. `rapid-png.ts` supplies decoded pixels and `rapid-trace.ts` supplies
 * the expected final lines; `rapid-observation.ts` uses the checks in trial comparisons.
 */
import type {DecodedPng} from './rapid-png-pixels';
import {decodeRapidPng} from './rapid-png';

type PixelRegion = {left: number; right: number; top: number; bottom: number};
type GridCell = {columns: number; rows: number; column: number; row: number};
type RenderGrid = Omit<GridCell, 'column' | 'row'>;
type ClipOrigin = {x: number; y: number};
export type RapidGlyphLines = Readonly<{finalLine: string; finalSentinel: string}>;
const zeroClipOrigin: ClipOrigin = {x: 0, y: 0};

/** Example: cellBounds(image, cell, 1, origin) returns half-open device pixel bounds. */
export function cellBounds(
  image: DecodedPng,
  {columns, rows, column, row}: GridCell,
  devicePixelRatio: number,
  clipOrigin: ClipOrigin
): PixelRegion {
  // The screenshot clip origin is CSS-scaled while the rendered terminal cells use device pixels.
  const rasterOriginX = Math.floor(clipOrigin.x * (devicePixelRatio - 1));
  const rasterOriginY = Math.floor(clipOrigin.y * (devicePixelRatio - 1));
  return {
    left: rasterOriginX + Math.floor((column * image.width * devicePixelRatio) / columns),
    right: rasterOriginX + Math.floor(((column + 1) * image.width * devicePixelRatio) / columns),
    top: rasterOriginY + Math.floor((row * image.height * devicePixelRatio) / rows),
    bottom: rasterOriginY + Math.floor(((row + 1) * image.height * devicePixelRatio) / rows)
  };
}

function pixelDiffers(left: DecodedPng, right: DecodedPng, offset: number) {
  for (let channel = 0; channel < left.channels; channel++) {
    if (left.pixels[offset + channel] !== right.pixels[offset + channel]) return true;
  }
  return false;
}

function* changedCoordinates(left: DecodedPng, right: DecodedPng, region: PixelRegion) {
  for (let y = region.top; y < region.bottom; y++) {
    for (let x = region.left; x < region.right; x++) {
      if (pixelDiffers(left, right, (y * left.width + x) * left.channels)) yield {x, y};
    }
  }
}

function cellDiffers(left: DecodedPng, right: DecodedPng, region: PixelRegion) {
  return !changedCoordinates(left, right, region).next().done;
}

function hasGlyphStroke(start: DecodedPng, final: DecodedPng, region: PixelRegion) {
  let changed = 0;
  const columns = new Set<number>();
  const rows = new Set<number>();
  for (const {x, y} of changedCoordinates(start, final, region)) {
    columns.add(x);
    rows.add(y);
    changed++;
  }
  // A lone changed pixel can be capture noise, but even the smallest recorded
  // punctuation mark spans several pixels in both axes.
  return changed >= 4 && columns.size >= 2 && rows.size >= 2;
}

function withinImage(start: number, end: number, size: number) {
  return start >= 0 && start < end && end <= size;
}

function isVisibleRegion(image: DecodedPng, region: PixelRegion) {
  return withinImage(region.left, region.right, image.width) && withinImage(region.top, region.bottom, image.height);
}

type GlyphRow = Readonly<{
  start: DecodedPng;
  final: DecodedPng;
  grid: RenderGrid;
  devicePixelRatio: number;
  clipOrigin: ClipOrigin;
  row: number;
  text: string;
}>;

function regionFor({start, grid, row, devicePixelRatio, clipOrigin}: GlyphRow, column: number) {
  return cellBounds(start, {...grid, column, row}, devicePixelRatio, clipOrigin);
}

function requireGlyphCells(line: GlyphRow) {
  const {start, final, row, text} = line;
  for (const [column, character] of [...text].entries()) {
    if (character === ' ') continue;
    const region = regionFor(line, column);
    if (!isVisibleRegion(start, region)) {
      throw new Error(`Rapid reference image does not contain glyph cell at row ${row}, column ${column}`);
    }
    if (!hasGlyphStroke(start, final, region)) {
      throw new Error(`Rapid reference image lacks glyph at row ${row}, column ${column}`);
    }
  }
}

function requireBlankControl(line: GlyphRow) {
  const {start, final, row, text, grid} = line;
  const blankControlColumn = text.length;
  if (blankControlColumn >= grid.columns) {
    throw new Error(`Rapid terminal screenshot has no blank control cell at row ${row}`);
  }
  const blankControl = regionFor(line, blankControlColumn);
  if (!isVisibleRegion(start, blankControl)) {
    throw new Error(
      `Rapid reference image does not contain blank control cell at row ${row}, column ${blankControlColumn}`
    );
  }
  if (cellDiffers(start, final, blankControl)) {
    throw new Error(`Rapid reference image changed the blank control cell at row ${row}, column ${blankControlColumn}`);
  }
}

function hasSamePixelDimensions(left: DecodedPng, right: DecodedPng) {
  return left.width === right.width && left.height === right.height && left.channels === right.channels;
}

function isValidGrid(image: DecodedPng, columns: number, rows: number, devicePixelRatio: number) {
  return (
    columns >= 1 &&
    rows >= 2 &&
    image.width >= columns &&
    image.height >= rows &&
    Number.isFinite(devicePixelRatio) &&
    devicePixelRatio > 0
  );
}

/** Example: requireRapidGlyphs rejects a screenshot that differs only at the cursor. */
export function requireRapidGlyphs(
  startPng: Buffer,
  finalPng: Buffer,
  {
    columns,
    rows,
    finalLine,
    finalSentinel,
    devicePixelRatio = 1,
    clipOrigin = zeroClipOrigin
  }: RenderGrid & RapidGlyphLines & {devicePixelRatio?: number; clipOrigin?: ClipOrigin}
) {
  const start = decodeRapidPng(startPng);
  const final = decodeRapidPng(finalPng);
  if (!hasSamePixelDimensions(start, final)) {
    throw new Error('Rapid terminal screenshots have different pixel dimensions');
  }
  if (!isValidGrid(start, columns, rows, devicePixelRatio)) {
    throw new Error('Rapid terminal screenshot has invalid grid dimensions or device pixel ratio');
  }

  const grid = {columns, rows};
  const expectedLines = [finalLine, finalSentinel];
  for (const [row, text] of expectedLines.entries()) {
    const line = {start, final, grid, devicePixelRatio, clipOrigin, row, text};
    requireGlyphCells(line);
    requireBlankControl(line);
  }
}
