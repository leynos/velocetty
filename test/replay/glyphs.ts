/** @file Deterministic atlas pressure with explicit row addressing to isolate reflow. */
import {isDeepStrictEqual} from 'node:util';

const symbols = '▘▝▖▗─┼╬é界🌐';
export const stationary = 'KEEP ▀ 界 é 🌐';
const reference = `\x1B[?25l\x1B[2J\x1B[H${stationary}`;
const pressurePages = 32;

function glyphRow(row: number) {
  const braille = Array.from({length: 32}, (_, i) => String.fromCodePoint(10_240 + ((row * 32 + i) % 256))).join('');
  return braille + symbols;
}

/** Example: glyphPage(0) starts below the stationary first row. */
export function glyphPage(page: number) {
  const rows = Array.from({length: 16}, (_, row) => {
    const colour = 16 + ((page * 16 + row) % 216);
    const style = row % 2 ? 1 : 3;
    return `\x1B[${row + 2};1H\x1B[2K\x1B[${style};38;5;${colour}m${glyphRow(row)}\x1B[0m`;
  });
  return `${rows.join('')}\x1B[18;1HEND`;
}

const narrow = (length: number) => Array.from({length}, () => 1);
const wide = [2, 0];
const rowWidths = [...narrow(40), ...wide, ...wide];
export const expectedGlyphs = {
  cursor: [3, 17],
  lines: [stationary, ...Array.from({length: 16}, (_, i) => glyphRow(i)), 'END'],
  widths: [[...narrow(7), ...wide, ...narrow(3), ...wide], ...Array.from({length: 16}, () => rowWidths), narrow(3)]
};

/** Example: verifyGlyphs(initial) rejects even a repeatable Unicode width error. */
export function verifyGlyphs({cursor, lines, widths}: typeof expectedGlyphs) {
  if (!isDeepStrictEqual(cursor, expectedGlyphs.cursor)) throw new Error('Incorrect sentinel position');
  if (!isDeepStrictEqual(lines, expectedGlyphs.lines)) throw new Error('Changed glyph text');
  if (!isDeepStrictEqual(widths, expectedGlyphs.widths)) throw new Error('Changed cell widths');
}

/** Example: verifyReturn(initial, current) checks the renderer independently of the terminal buffer. */
export function verifyReturn(referenceHash: string, observedHash: string) {
  if (referenceHash !== observedHash) throw new Error('Returning page differs');
}

/** Example: glyphCycle().trace replays the initial frame, 32 pressure pages and one return. */
export function glyphCycle() {
  const pressure = Array.from({length: pressurePages}, (_, i) => glyphPage(i + 1));
  const start = reference + glyphPage(0);
  return {start, pressure, trace: Buffer.from(start + pressure.join('') + glyphPage(0))};
}
