/** @file Locate the true-colour control and sample the five BGRA cell centres or explain why that failed. */
export type SamplingFailure = 'invalid-size' | 'control-absent' | 'control-clipped';
type GridSample = {ok: true; pixels: number[][]} | {ok: false; reason: SamplingFailure};

type Grid = Readonly<{width: number; height: number; cellWidth: number}>;

function locateControl(bitmap: Buffer, {width, cellWidth}: Grid, control: Buffer) {
  const first = bitmap.indexOf(control);
  if (first === -1 || first % 4 !== 0) return {ok: false, reason: 'control-absent'} as const;
  const x = (first / 4) % width;
  // A clipped control cannot tell us its own width. Use the mounted grid's
  // pitch and reject before a read could cross the current scanline.
  if (x < 4 * cellWidth || x + cellWidth > width) return {ok: false, reason: 'control-clipped'} as const;
  for (let offset = first; offset < first + 4 * cellWidth; offset += 4) {
    if (!bitmap.subarray(offset, offset + 4).equals(control)) return {ok: false, reason: 'control-clipped'} as const;
  }
  return {ok: true, first, x} as const;
}

/** Example: sampleGrid locates column four in an Electron BGRA bitmap and reads all five centres. */
export function sampleGrid(bitmap: Buffer, grid: Grid, control = Buffer.from([48, 32, 16, 255])): GridSample {
  const {width, height, cellWidth} = grid;
  if (![width, height, cellWidth].every((value) => Number.isSafeInteger(value) && value > 0))
    return {ok: false, reason: 'invalid-size'};
  if (width < 5) return {ok: false, reason: 'invalid-size'};
  if (bitmap.length !== width * height * 4 || control.length !== 4) return {ok: false, reason: 'invalid-size'};
  const location = locateControl(bitmap, grid, control);
  if (!location.ok) return location;
  const {first, x} = location;
  const y = Math.min(height - 1, Math.floor(first / 4 / width) + 2);
  const pixels = Array.from({length: 5}, (_, i) => {
    const offset = 4 * (width * y + Math.floor(x + (i - 3.5) * cellWidth));
    return [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]];
  });
  return {ok: true, pixels};
}
