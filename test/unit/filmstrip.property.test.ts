/** @file Check synchronized-frame classification over generated hashes and timings. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {classify, verifyPair, type Picture} from '../replay/filmstrip';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const hash = fc.constantFrom('A', 'B', 'C', 'D');
const elapsed = fc.oneof(fc.integer({min: 0, max: 1500}), fc.constantFrom(999, 1000, 1001));
const picture = fc.record({hash, elapsed});
const changingStrip = fc.tuple(picture, picture, picture, picture).filter((strip) => strip[0].hash !== strip[3].hash);
const control: Picture[] = [
  {hash: 'A', elapsed: 0},
  {hash: 'C', elapsed: 100},
  {hash: 'P', elapsed: 200},
  {hash: 'B', elapsed: 300}
];

test('classification flags match generated four-checkpoint strips', () => {
  fc.assert(
    fc.property(changingStrip, ([first, clear, partial, last]) => {
      const result = classify([first, clear, partial, last]);
      expect(result.exposed).toBe(clear.hash !== first.hash || partial.hash !== first.hash);
      expect(result.intermediate).toBe(
        [clear, partial].some(({hash: current}) => current !== first.hash && current !== last.hash)
      );
      expect(result.beforeTimeout).toBe(Math.max(clear.elapsed, partial.elapsed, last.elapsed) < 1000);
    }),
    {numRuns: fastCheckRunCount(), seed: 424_001}
  );
});

test('comparison rejects every generated endpoint mismatch', () => {
  const endpoints = fc.tuple(fc.constantFrom('C', 'D'), fc.constantFrom('E', 'F'));
  fc.assert(
    fc.property(endpoints, ([start, end]) => {
      const sync: Picture[] = [
        {hash: start, elapsed: 0},
        {hash: 'A', elapsed: 100},
        {hash: 'A', elapsed: 200},
        {hash: end, elapsed: 300}
      ];
      expect(() => verifyPair(control, sync, false)).toThrow('Endpoints differ');
    }),
    {numRuns: fastCheckRunCount(), seed: 424_002}
  );
});

test('strict comparison rejects generated exposed frames', () => {
  const exposedStrip = fc.tuple(
    fc.constantFrom('B', 'C'),
    hash,
    fc.integer({min: 0, max: 999}),
    fc.integer({min: 0, max: 999})
  );
  fc.assert(
    fc.property(exposedStrip, ([clear, partial, clearElapsed, partialElapsed]) => {
      const sync: Picture[] = [
        {hash: 'A', elapsed: 0},
        {hash: clear, elapsed: clearElapsed},
        {hash: partial, elapsed: partialElapsed},
        {hash: 'B', elapsed: 500}
      ];
      expect(() => verifyPair(control, sync, true)).toThrow('Partial frame');
    }),
    {numRuns: fastCheckRunCount(), seed: 424_003}
  );
});

test('strict comparison rejects generated sequences that reach the deadline', () => {
  const lateTiming = fc.tuple(
    fc.integer({min: 0, max: 999}),
    fc.integer({min: 0, max: 999}),
    fc.integer({min: 1000, max: 1500})
  );
  fc.assert(
    fc.property(lateTiming, ([clearElapsed, partialElapsed, finalElapsed]) => {
      const sync: Picture[] = [
        {hash: 'A', elapsed: 0},
        {hash: 'A', elapsed: clearElapsed},
        {hash: 'A', elapsed: partialElapsed},
        {hash: 'B', elapsed: finalElapsed}
      ];
      expect(() => verifyPair(control, sync, true)).toThrow('window');
    }),
    {numRuns: fastCheckRunCount(), seed: 424_004}
  );
});
