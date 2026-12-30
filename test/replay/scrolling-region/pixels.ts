/** @file Measure terminal pixels and hash complete guard bands from a single frame. */
import type {TraceStep} from './oracle';
import {createHash} from 'node:crypto';
import {geometry} from './oracle';

export type VisualRows = Readonly<{firstTextTop: number; stride: number; textHeight: number}>;

/** Example: a pair of adjacent lit scanlines forms one inclusive group. */
export function inkGroups(inkRows: readonly boolean[]) {
  const groups: {start: number; end: number}[] = [];
  for (let y = 0; y < inkRows.length; y++) {
    if (!inkRows[y]) continue;
    const last = groups.at(-1);
    if (last?.end === y - 1) last.end = y;
    else groups.push({start: y, end: y});
  }
  return groups;
}

/** Example: measureVisualRows(ink) estimates line spacing from the median of the first gaps. */
export function measureVisualRows(ink: readonly boolean[]): VisualRows {
  const groups = inkGroups(ink);
  if (groups.length < 4) throw new Error('Cannot measure four text rows in the setup picture');
  const gaps = groups
    .slice(1, 6)
    .map((group, index) => group.start - groups[index].start)
    .toSorted((a, b) => a - b);
  return {
    firstTextTop: groups[0].start,
    stride: gaps[Math.floor(gaps.length / 2)],
    textHeight: groups[0].end - groups[0].start + 1
  };
}

type Box = Readonly<{x: number; y: number; width: number; height: number}>;
/** Example: Linux zoom makes a 100 CSS pixel screen occupy 120 device pixels. */
export function scaledScreen(box: Box, scale: number) {
  return {
    x: Math.round(box.x * scale),
    y: Math.round(box.y * scale),
    width: Math.round(box.width * scale),
    height: Math.round(box.height * scale)
  };
}
type Pixels = Readonly<{width: number; height: number; rgba: readonly number[]}>;
/** Example: a lit pixel at the right edge of a scanline still contributes to the row. */
export function inkRows({width, height, rgba}: Pixels) {
  const background = rgba.slice(0, 3);
  return Array.from({length: height}, (_, y) => {
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * 4;
      if (background.some((value, channel) => Math.abs(rgba[pixel + channel] - value) > 30)) return true;
    }
    return false;
  });
}

/** Example: a clipped eighth row invalidates the evidence even if the first guard matches. */
export function guardHashes({width, height, rgba}: Pixels, rows: readonly number[], metrics: VisualRows) {
  if (width <= 0 || rgba.length !== width * height * 4) throw new Error('Invalid pixel buffer');
  if (Math.abs(height - geometry.rows * metrics.stride) > 1)
    throw new Error('Incomplete terminal picture for guard comparison');
  const buffer = Buffer.from(rgba);
  const offset = (row: number) => Math.round((row * height) / geometry.rows) * width * 4;
  return Object.fromEntries(
    rows.map((row) => [
      row,
      createHash('sha256')
        .update(buffer.subarray(offset(row), offset(row + 1)))
        .digest('hex')
    ])
  );
}

export class PictureError extends Error {
  constructor(
    readonly id: string,
    readonly png: Buffer,
    cause: unknown
  ) {
    super(`${id}: ${String(cause)}`, {cause});
    this.name = 'PictureError';
  }
}

/** Example: if blank pixels prevent measurement, the report can still retain the source image. */
export async function measurePicture(
  step: TraceStep,
  png: Buffer,
  decode: (png: Buffer) => Promise<Pixels>,
  metrics?: VisualRows
) {
  try {
    const pixels = await decode(png);
    const measured = metrics ?? measureVisualRows(inkRows(pixels));
    const guards = guardHashes(pixels, step.expected.guardRows, measured);
    const picture = createHash('sha256').update(png).digest('hex');
    return {png, visual: {picture, guards, metrics: measured}};
  } catch (error) {
    throw new PictureError(step.id, png, error);
  }
}
