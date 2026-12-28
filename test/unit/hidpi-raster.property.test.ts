/**
 * @file Check the raster oracle across generated four-channel images with independent dimensions.
 * Compare packed pixels against individual channel bytes and inspect every replicated quadrant.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {changedPixels, doubled} from '../replay/hidpi/raster';

const extent = fc.integer({min: 1, max: 10});
const pairs = fc.tuple(extent, extent).chain(([width, height]) => {
  const size = width * height * 4;
  const data = fc
    .uint8Array({minLength: size, maxLength: size})
    .map((bytes) => ({width, height, data: Buffer.from(bytes)}));
  return fc.tuple(data, data);
});

test('pixel distance counts changed pixels once in either direction', () => {
  fc.assert(
    fc.property(pairs, ([a, b]) => {
      let different = 0;
      for (let start = 0; start < a.data.length; start += 4) {
        if (!a.data.subarray(start, start + 4).equals(b.data.subarray(start, start + 4))) different++;
      }
      expect(changedPixels(a, a)).toBe(0);
      expect(changedPixels(a, b)).toBe(different);
      expect(changedPixels(b, a)).toBe(different);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('doubling copies every channel of each source pixel to four output pixels', () => {
  fc.assert(
    fc.property(pairs, ([a]) => {
      const result = doubled(a);
      expect([result.width, result.height, result.data.length]).toEqual([2 * a.width, 2 * a.height, 4 * a.data.length]);
      const expected = Buffer.from(
        result.data.map((_, i) => {
          const x = Math.floor((i / 4) % result.width);
          const y = Math.floor(i / 4 / result.width);
          return a.data[(Math.floor(y / 2) * a.width + Math.floor(x / 2)) * 4 + (i % 4)];
        })
      );
      expect(result.data.equals(expected)).toBe(true);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
