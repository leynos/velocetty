/**
 * @file Generate independent BGRA placements for palette-grid.ts.
 * Build the expected RGB samples with palette-fixtures.ts before the replay
 * locates the control, so an off-by-one centre or scanline cannot move the oracle.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {sampleGrid} from '../replay/palette-grid';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {sampleRow} from './palette-fixtures';

const control = [16, 32, 48];
const pixel = sampleRow([control]);
const channel = fc.integer({min: 0, max: 255});
const colour = fc.tuple(channel, channel, channel).filter(([r, g, b]) => r !== 16 || g !== 32 || b !== 48);
const padding = fc.integer({min: 0, max: 18});
const placement = fc.record({
  left: padding,
  right: padding,
  above: fc.integer({min: 0, max: 8}),
  below: fc.integer({min: 0, max: 6}),
  cellWidth: fc.integer({min: 1, max: 12}),
  background: colour,
  centres: fc.array(colour, {minLength: 5, maxLength: 5})
});

test('a shifted control locates all five centres at any pitch and clamps to the last scanline', () => {
  fc.assert(
    fc.property(placement, ({left, right, above, below, cellWidth, background, centres}) => {
      const width = left + 5 * cellWidth + right;
      const height = above + 1 + below;
      const bitmap = Buffer.alloc(4 * width * height, sampleRow([background]));
      const row = above + Math.min(2, below);
      const expected = centres.map((rgb, i) => (i === 4 && below === 0 ? control : rgb));
      for (const [index, rgb] of expected.entries()) {
        const centre = left + index * cellWidth + Math.floor(cellWidth / 2);
        sampleRow([rgb]).copy(bitmap, 4 * (row * width + centre));
      }
      const start = 4 * (above * width + left + 4 * cellWidth);
      bitmap.fill(pixel, start, start + 4 * cellWidth);
      expect(sampleGrid(bitmap, {width, height, cellWidth})).toEqual({ok: true, pixels: expected});
    }),
    {seed: 411_344, numRuns: fastCheckRunCount()}
  );
});

test('invalid geometry, absent controls and partial control runs have distinct diagnoses', () => {
  fc.assert(
    fc.property(
      placement,
      fc.integer({min: 1, max: 3}),
      ({left, right, above, below, cellWidth, background}, shift) => {
        // A multi-pixel control can be cut short even when its first pixel fits.
        const pitch = cellWidth + 1;
        const width = left + 5 * pitch + right;
        const height = above + 2 + below;
        const grid = {width, height, cellWidth: pitch};
        const bitmap = Buffer.alloc(4 * width * height, sampleRow([background]));
        const start = 4 * (above * width + left + 4 * pitch);
        const absent = {ok: false, reason: 'control-absent'} as const;
        expect(sampleGrid(bitmap, grid)).toEqual(absent);
        const shifted = Buffer.from(bitmap);
        pixel.copy(shifted, start + shift);
        expect(sampleGrid(shifted, grid)).toEqual(absent);

        const invalid = {ok: false, reason: 'invalid-size'} as const;
        expect(sampleGrid(bitmap.subarray(shift), grid)).toEqual(invalid);
        expect(sampleGrid(bitmap, grid, pixel.subarray(shift))).toEqual(invalid);
        expect(sampleGrid(bitmap, {...grid, cellWidth: 0})).toEqual(invalid);
        expect(sampleGrid(bitmap, {...grid, cellWidth: pitch + 0.5})).toEqual(invalid);
        expect(sampleGrid(Buffer.alloc(4 * shift * height), {...grid, width: shift})).toEqual(invalid);

        const clipped = {ok: false, reason: 'control-clipped'} as const;
        // The right-edge run continues into the next scanline. A byte-only
        // search would accept it despite the missing pixel in the control row.
        for (const [x, length] of [
          [4 * pitch - 1, pitch],
          [width - pitch + 1, pitch],
          [left + 4 * pitch, pitch - 1]
        ]) {
          const cut = Buffer.from(bitmap);
          const offset = 4 * (above * width + x);
          cut.fill(pixel, offset, offset + 4 * length);
          expect(sampleGrid(cut, grid)).toEqual(clipped);
        }
      }
    ),
    {seed: 411_345, numRuns: fastCheckRunCount()}
  );
});
