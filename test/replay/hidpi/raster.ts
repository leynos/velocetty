/** @file Compare native-size frames and construct a deliberately enlarged reference, independently of cells. */
import {createHash} from 'node:crypto';

export type Pixels = {width: number; height: number; data: Buffer};

type TilePane = {dpr: number; terminal: {x: number; y: number}; cssCell: {height: number}};

// Electron returns BGRA bytes on Linux. Sample block interiors to allow
// interpolated edges and cell rounding at fractional display scales.
const orange = Buffer.from([0, 153, 255, 255]);
const cyan = Buffer.from([255, 153, 0, 255]);

/** Example: hasImageTile(frame, pane) checks the 24 × 12 tile on grid row ten. */
export function hasImageTile({width, height, data}: Pixels, {terminal, dpr, cssCell}: TilePane) {
  const top = terminal.y + 9 * cssCell.height;
  const matches = (x: number, y: number, colour: Buffer) => {
    const column = Math.floor((terminal.x + x) * dpr);
    const row = Math.floor((top + y) * dpr);
    if (column < 0 || column >= width) return false;
    if (row < 0 || row >= height) return false;
    const offset = (row * width + column) * 4;
    return data.subarray(offset, offset + 4).equals(colour);
  };
  const band = (y: number, left: Buffer, right: Buffer) =>
    [4, 8].every((x) => matches(x, y, left) && matches(x + 12, y, right));
  return band(3, orange, cyan) && band(9, cyan, orange);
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
