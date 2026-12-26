/** @file Matching cells alone cannot certify palette redraws. */
import {expect, test} from 'bun:test';
import {verifyPalette} from '../replay/palette';

test('reject a stale palette without changing any cell indices', () => {
  const frame = {cells: [[' ', 42, -1, 0, 0]], pixels: Array.from({length: 5}, () => [0, 215, 135])};
  expect(() => verifyPalette(frame, frame, [204, 34, 51])).toThrow();
});
