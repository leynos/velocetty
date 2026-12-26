/** @file Deterministic atlas pressure with explicit row addressing to isolate reflow. */
const blocks = ['▘▝▖▗', '─┼╬', 'é', '界', '🌐'];
/** Example: glyphPage(0) starts below the stationary first row. */
export function glyphPage(page: number) {
  return (
    Array.from({length: 16}, (_, row) => {
      const colour = 16 + ((page * 16 + row) % 216);
      const braille = Array.from({length: 32}, (_, i) => String.fromCodePoint(10_240 + ((row * 32 + i) % 256))).join(
        ''
      );
      return (
        '\x1B[' +
        (row + 2) +
        ';1H\x1B[2K\x1B[' +
        (row % 2 ? 1 : 3) +
        ';38;5;' +
        colour +
        'm' +
        braille +
        blocks.join('') +
        '\x1B[0m'
      );
    }).join('') + '\x1B[18;1HEND'
  );
}

/** Example: reject even a single changed pixel in a returning page. */
export function verifyReturn(reference: string, observed: string, cursor: number[]) {
  if (cursor[0] !== 3 || cursor[1] !== 17) throw new Error('Incorrect sentinel position');
  if (reference !== observed) throw new Error('Returning page differs');
}
