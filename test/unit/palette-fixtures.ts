/** @file Share independent reference cells and synthetic BGRA scanlines across palette tests. */

export const archivedCells = [
  [' ', 42, -1, false, false, true, false, false],
  [' ', 42, -1, true, false, true, false, false],
  [' ', -1, 42, false, true, false, true, false],
  [' ', -1, -1, false, false, false, false, false],
  [' ', 1_056_816, -1, false, false, false, false, true]
];

/** Example: the first three columns use indexed colour 42 before either OSC command. */
export function referenceFrame() {
  const green = [0, 215, 135];
  const defaults = {
    chars: ' ',
    background: -1,
    foreground: -1,
    bold: false,
    inverse: false,
    isBgPalette: false,
    isFgPalette: false,
    isBgRGB: false
  };
  const frame = {
    cells: [
      {...defaults, background: 42, isBgPalette: true},
      {...defaults, background: 42, isBgPalette: true, bold: true},
      {...defaults, foreground: 42, isFgPalette: true, inverse: true},
      {...defaults},
      {...defaults, background: 0x10_20_30, isBgRGB: true}
    ],
    pixels: [green, green, green, [0, 0, 0], [16, 32, 48]]
  };
  return frame;
}

/** Example: convert an RGB row into opaque pixels in Electron's native BGRA byte order. */
export function sampleRow(rgb: number[][]) {
  return Buffer.from(rgb.flatMap(([r, g, b]) => [b, g, r, 255]));
}
