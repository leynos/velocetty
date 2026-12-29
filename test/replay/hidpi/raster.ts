/** @file Compare native-size frames and construct a deliberately enlarged reference, independently of cells. */
import {createHash} from 'node:crypto';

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
