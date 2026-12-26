/** @file Matching cells alone cannot certify palette redraws. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {digest} from '../replay/digest';
import {paletteInput, verifyPalette, verifyReference} from '../replay/palette';

test('reject a stale palette without changing any cell indices', () => {
  const frame = {cells: [[' ', 42, -1, 0, 0]], pixels: Array.from({length: 5}, () => [0, 215, 135])};
  expect(() => verifyPalette(frame, frame, [204, 34, 51])).toThrow();
});

test('short and stress replays retain the reviewed image and OSC terminators', () => {
  const short = Buffer.from(paletteInput(1));
  expect(digest(short)).toBe('d7766d856c045ab1bec3f4b7a984d51c410b33834d5a6308c4edab0fd46bd5b8');
  const stress = Buffer.from(paletteInput(20));
  expect(digest(stress)).toBe('b5833571ac03bf5677308f93ac6780eb22f9dc4287b217264e1efa39d784b12b');
});

test('the reference must use actual palette entries and the two fixed controls', () => {
  const green = [0, 215, 135];
  const frame = {
    cells: [
      [' ', 42, -1, false, false, true, false, false],
      [' ', 42, -1, true, false, true, false, false],
      [' ', -1, 42, false, true, false, true, false],
      [' ', -1, -1, false, false, false, false, false],
      [' ', 1_056_816, -1, false, false, false, false, true]
    ],
    pixels: [green, green, green, [0, 0, 0], [16, 32, 48]]
  };
  verifyReference(frame);
  fc.assert(
    fc.property(
      fc.integer({min: 0, max: 4}),
      fc.integer({min: 0, max: 2}),
      fc.integer({min: 1, max: 255}),
      (cell, channel, difference) => {
        const changed = structuredClone(frame);
        changed.pixels[cell] = [...changed.pixels[cell]];
        changed.pixels[cell][channel] ^= difference;
        expect(() => verifyReference(changed)).toThrow();
        expect(() => verifyPalette(frame, changed, green)).toThrow();
        const reindexed = structuredClone(frame);
        reindexed.cells[cell][1] = 42 + difference;
        expect(() => verifyPalette(frame, reindexed, green)).toThrow();
      }
    ),
    {numRuns: fastCheckRunCount(), seed: 411_343}
  );
});
