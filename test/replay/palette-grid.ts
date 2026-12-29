/** @file Locate the true-colour control and sample the five BGRA cell centres or explain why that failed. */
export type SamplingFailure = 'invalid-size' | 'control-absent' | 'control-clipped';
type GridSample = {ok: true; pixels: number[][]} | {ok: false; reason: SamplingFailure};

function locateControl(bitmap: Buffer, width: number, control: Buffer) {
  const first = bitmap.indexOf(control);
  if (first === -1 || first % 4 !== 0) return {ok: false, reason: 'control-absent'} as const;
  const x = (first / 4) % width;
  let end = first;
  while (bitmap.subarray(end, end + 4).equals(control)) end += 4;
  const cellWidth = (end - first) / 4;
  if (x < 4 * cellWidth || x + cellWidth > width) return {ok: false, reason: 'control-clipped'} as const;
  return {ok: true, first, x, cellWidth} as const;
}

/** Example: sampleGrid locates column four in an Electron BGRA bitmap and reads all five centres. */
export function sampleGrid(
  bitmap: Buffer,
  width: number,
  height: number,
  control = Buffer.from([48, 32, 16, 255])
): GridSample {
  if (width < 5 || height < 1) return {ok: false, reason: 'invalid-size'};
  if (bitmap.length !== width * height * 4 || control.length !== 4) return {ok: false, reason: 'invalid-size'};
  const location = locateControl(bitmap, width, control);
  if (!location.ok) return location;
  const {first, x, cellWidth} = location;
  const y = Math.min(height - 1, Math.floor(first / 4 / width) + 2);
  const pixels = Array.from({length: 5}, (_, i) => {
    const offset = 4 * (width * y + Math.floor(x + (i - 3.5) * cellWidth));
    return [bitmap[offset + 2], bitmap[offset + 1], bitmap[offset]];
  });
  return {ok: true, pixels};
}
