/** @file Verify accepted PNG headers for the rapid terminal image oracle. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {readRapidPngHeader} from '../runtime-smoke/rapid-png-header';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

test('only supported 8-bit truecolour encodings qualify', () => {
  const encoding = fc.tuple(
    fc.constantFrom(1, 8, 16),
    fc.constantFrom(0, 2, 3, 4, 6),
    fc.boolean(),
    fc.boolean(),
    fc.boolean()
  );
  fc.assert(
    fc.property(encoding, ([bits, type, compression, filter, interlace]) => {
      const header = Buffer.from([
        0,
        0,
        0,
        7,
        0,
        0,
        0,
        3,
        bits,
        type,
        Number(compression),
        Number(filter),
        Number(interlace)
      ]);
      const read = () => readRapidPngHeader(header);
      const trueColour = bits === 8 && [2, 6].includes(type);
      if (trueColour && !header.subarray(10).some(Boolean)) {
        expect(read()).toEqual({width: 7, height: 3, channels: type === 2 ? 3 : 4});
      } else expect(read).toThrow('Unsupported PNG');
    }),
    {numRuns: fastCheckRunCount()}
  );
});
