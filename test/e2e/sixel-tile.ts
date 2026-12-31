/**
 * @file Define two tiny sixel rasters and a read-only pixel oracle for renderer-csp.
 * The oracle reads only the screenshot's BGRA bytes. It neither modifies the
 * snapshot nor consults terminal state, so allocating an invisible image fails.
 */
export type SixelRoute = 'renderer' | 'pty';

// The two routes use different palettes so a previous frame cannot satisfy both.
const palettes = {
  renderer: ['100;0;0', '0;100;0'],
  pty: ['0;0;100', '100;100;0']
} as const;

/** Example: sixelTile('renderer') paints adjacent red and green 32 x 30 blocks. */
export function sixelTile(route: SixelRoute) {
  const [left, right] = palettes[route];
  const bands = Array.from({length: 5}, () => '#1!32~#2!32~').join('-');
  return `\x1B[2J\x1B[H\x1BPq#1;2;${left}#2;2;${right}${bands}\x1B\\`;
}

const matches = (channel: number, high: boolean) => (high ? channel >= 220 : channel <= 35);

function pixelMatcher(colour: string) {
  const [red, green, blue] = colour.split(';');
  return (bytes: Uint8Array, offset: number) =>
    matches(bytes[offset], blue === '100') &&
    matches(bytes[offset + 1], green === '100') &&
    matches(bytes[offset + 2], red === '100') &&
    bytes[offset + 3] === 255;
}

// Locate adjacent solid interiors instead of assuming the screen starts at
// a fixed offset. Allow three interpolated pixels at the scaled colour edge.
const side = 12;
const separation = side + 3;

/** Example: hasSixelTile(bitmap, 128, 'pty') requires blue and yellow 12 x 12 interiors. */
export function hasSixelTile(bytes: Uint8Array, width: number, route: SixelRoute) {
  if (width < side + separation) return false;
  const [left, right] = palettes[route].map(pixelMatcher);
  const heights = new Uint16Array(width);
  const stride = width * 4;
  for (let row = 0; row + stride <= bytes.length; row += stride) {
    let run = 0;
    for (let x = 0; x + separation < width; x++) {
      const offset = row + 4 * x;
      const pair = left(bytes, offset) && right(bytes, offset + 4 * separation);
      heights[x] = pair ? heights[x] + 1 : 0;
      run = heights[x] >= side ? run + 1 : 0;
      if (run === side) return true;
    }
  }
  return false;
}
