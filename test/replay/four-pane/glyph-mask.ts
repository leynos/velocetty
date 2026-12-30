/** @file Score normalized expected and captured glyph masks. */
export type CapturedGlyphCell = Readonly<{
  row: number;
  column: number;
  glyph: string;
  width: number;
  height: number;
  expected: string;
  alternatives?: readonly string[];
  actual: string;
}>;

const backgroundDifference = 72;

function decodeRgba(cell: CapturedGlyphCell, expected: boolean) {
  const rgba = Buffer.from(expected ? cell.expected : cell.actual, 'base64');
  return cell.width > 0 && cell.height > 0 && rgba.length === cell.width * cell.height * 4 ? rgba : null;
}

function mostCommonRgb({pixels, included}: Readonly<{pixels: Buffer; included: readonly boolean[]}>) {
  const counts = new Map<string, number>();
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (!included[offset / 4]) continue;
    const color = `${pixels[offset] ?? 0},${pixels[offset + 1] ?? 0},${pixels[offset + 2] ?? 0}`;
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  return [...counts.entries()].toSorted((left, right) => right[1] - left[1])[0]?.[0] ?? null;
}

function expectedMask(cell: CapturedGlyphCell) {
  const pixels = decodeRgba(cell, true);
  if (pixels === null) return null;
  return Array.from({length: cell.width * cell.height}, (_, index) => pixels[index * 4 + 3] ?? 0);
}

function actualMask({cell, expected}: Readonly<{cell: CapturedGlyphCell; expected: readonly number[]}>) {
  const pixels = decodeRgba(cell, false);
  if (pixels === null) return null;
  const background = mostCommonRgb({pixels, included: expected.map((ink) => ink < 64)});
  if (!background) return null;
  const [red, green, blue] = background.split(',').map(Number);
  return Array.from({length: cell.width * cell.height}, (_, index) => {
    const offset = index * 4;
    const difference =
      Math.abs((pixels[offset] ?? 0) - red) +
      Math.abs((pixels[offset + 1] ?? 0) - green) +
      Math.abs((pixels[offset + 2] ?? 0) - blue);
    return difference;
  });
}

type GlyphMasks = Readonly<{width: number; height: number; expected: readonly number[]; actual: readonly number[]}>;

function overlap({width, height, expected, actual}: GlyphMasks, dx: number, dy: number) {
  let product = 0;
  for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y++) {
    for (let x = Math.max(0, -dx); x < Math.min(width, width - dx); x++) {
      product += (expected[y * width + x] ?? 0) * (actual[(y + dy) * width + x + dx] ?? 0);
    }
  }
  return product;
}

function energy(mask: readonly number[]) {
  return mask.reduce((sum, value) => sum + value * value, 0);
}

// Soft Dice on unit-length masks equals their normalized dot product. Count
// the whole cell in the denominator even when shifting ink past its edge.
function alignedDice(masks: GlyphMasks) {
  const ink = energy(masks.expected);
  const actual = energy(masks.actual);
  const scale = Math.sqrt(ink * actual);
  if (!scale) return 0;
  // A half-pixel advance averages adjacent placements. Include both full
  // copies in the norm, even when a shifted edge falls outside the crop.
  const adjacent = overlap({...masks, actual: masks.expected}, 1, 0);
  const pairScale = Math.sqrt(2 * (ink + adjacent) * actual);
  let best = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const left = overlap(masks, -1, dy);
    const middle = overlap(masks, 0, dy);
    const right = overlap(masks, 1, dy);
    const side = Math.max(left, right);
    best = Math.max(best, middle / scale, side / scale, (middle + side) / pairScale);
  }
  return Math.min(1, best);
}

/** Example: tolerate a two-device-pixel baseline shift but reject a better match for a stale digit. */
export function glyphMaskDice({cell}: Readonly<{cell: CapturedGlyphCell}>) {
  const expected = expectedMask(cell);
  if (!expected) return null;
  const actual = actualMask({cell, expected});
  if (!actual) return null;
  const hasInk = actual.some((value) => value >= backgroundDifference);
  if (cell.glyph === ' ') return !hasInk && energy(expected) === 0 ? 1 : 0;
  if (!hasInk) return 0;
  return distinguishGlyph(cell, {expected, actual, width: cell.width, height: cell.height});
}

function distinguishGlyph(cell: CapturedGlyphCell, masks: GlyphMasks) {
  const {expected, actual} = masks;
  const score = alignedDice({...cell, expected, actual});
  for (const alternative of cell.alternatives ?? []) {
    const other = expectedMask({...cell, expected: alternative});
    if (!other) return null;
    if (alignedDice({...cell, expected: other, actual}) >= score) return 0;
  }
  return score;
}
