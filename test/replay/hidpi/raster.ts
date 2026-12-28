/** @file Compare native-size frames and construct a deliberately enlarged reference, independently of cells. */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication} from 'playwright';
import {z} from 'zod';

export type Pixels = {width: number; height: number; data: Buffer};
/** Example: hasImageTile(frame) requires both opaque colours of the synthetic SIXEL grid. */
export function hasImageTile({data}: Pixels) {
  // These two colours exchange red and blue, so the pair works in both BGRA and RGBA.
  const orange = Buffer.from([255, 153, 0, 255]);
  const cyan = Buffer.from([0, 153, 255, 255]);
  return data.includes(orange) && data.includes(cyan);
}

/** Example: digest(png) identifies the exact encoded capture without storing its path. */
export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function assertComparable(a: Pixels, b: Pixels) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('Raster dimensions differ');
  if (a.data.length !== a.width * a.height * 4 || a.data.length !== b.data.length)
    throw new Error('Unexpected pixel data length');
}

/** Example: changedPixels(a, b) counts each changed pixel once even when multiple channels differ. */
export function changedPixels(a: Pixels, b: Pixels) {
  assertComparable(a, b);
  let count = 0;
  for (let offset = 0; offset < a.data.length; offset += 4) {
    if (a.data.readUInt32LE(offset) !== b.data.readUInt32LE(offset)) count++;
  }
  return count;
}

/** Example: doubled(one) reproduces a nearest-neighbour 1× to 2× bitmap enlargement. */
export function doubled({width, height, data}: Pixels): Pixels {
  const result = Buffer.alloc(width * height * 16);
  for (let y = 0; y < height * 2; y++) {
    for (let x = 0; x < width * 2; x++) {
      const from = (Math.floor(y / 2) * width + Math.floor(x / 2)) * 4;
      result.writeUInt32LE(data.readUInt32LE(from), (y * width * 2 + x) * 4);
    }
  }
  return {width: width * 2, height: height * 2, data: result};
}

/** Example: decode(app, png) uses Electron's existing PNG decoder without a new runtime dependency. */
export async function decode(app: ElectronApplication, png: Buffer) {
  const frame = await app.evaluate(({nativeImage}, bytes) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes, 'base64'));
    if (image.isEmpty()) throw new Error('Invalid PNG');
    return {...image.getSize(), data: image.toBitmap().toString('base64')};
  }, png.toString('base64'));
  return {...frame, data: Buffer.from(frame.data, 'base64')};
}

const referenceSchema = z.object({
  window: z.object({scaleFactor: z.literal(1), zoom: z.number()}),
  pane: z.object({renderer: z.enum(['webgl', 'canvas'])}),
  cells: z.string(),
  deviations: z.tuple([z.literal(0), z.literal(0)]),
  frames: z.array(z.string()).length(3)
});

type Comparison = {cells: string; renderer: string; zoom: number};

/** Example: verifyReference(report, png, trial) rejects unrelated displays or stale captures. */
export function verifyReference(report: unknown, png: Buffer, trial: Comparison) {
  const info = referenceSchema.parse(report);
  if (info.cells !== trial.cells || info.frames.some((hash) => hash !== digest(png)))
    throw new Error('Mismatched cells or capture');
  if (info.pane.renderer !== trial.renderer || info.window.zoom !== trial.zoom)
    throw new Error('Mismatched renderer or browser zoom');
}

/** Example: negativeControl(app, directory, trial) supplies a checked 1× reference for a 2× run. */
export async function negativeControl(app: ElectronApplication, directory: string, trial: Comparison) {
  const info: unknown = JSON.parse(await readFile(path.join(directory, 'report.json'), 'utf8'));
  const png = await readFile(path.join(directory, 'app-0.png'));
  verifyReference(info, png, trial);
  const image = doubled(await decode(app, png));
  const encoded = await app.evaluate(
    ({nativeImage}, {width, height, data}) => {
      return nativeImage.createFromBitmap(Buffer.from(data, 'base64'), {width, height}).toPNG().toString('base64');
    },
    {...image, data: image.data.toString('base64')}
  );
  return {image, png: Buffer.from(encoded, 'base64')};
}

/** Example: a change equal to the largest observed deviation is inconclusive. */
export function controlDecision(
  deviations: readonly number[],
  changed: number | null,
  mixed = Number.POSITIVE_INFINITY
) {
  if (deviations.length === 0) throw new Error('Missing repeated frame comparisons');
  const tolerance = Math.max(...deviations);
  return {tolerance, control: changed === null ? null : {changed, rejected: changed > tolerance && mixed > tolerance}};
}
