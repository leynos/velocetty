/**
 * @file Exercise classifier invariants over generated filmstrip observations.
 * Concrete expected outcomes keep the properties independent of the formulas
 * implemented by filmstrip.ts while exploring capture times and frame labels.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {classify, verifyPair, type Picture} from '../replay/filmstrip';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const hash = fc.constantFrom('A', 'B', 'C', 'D');
const frame = (hash: string, captureCompletedAtMs: number): Picture => ({
  hash,
  captureStartedAtMs: Math.max(0, captureCompletedAtMs - 10),
  captureCompletedAtMs,
  deadlineAtMs: 1000,
  finalFrameObserved: true
});
const control: Picture[] = [frame('A', 10), frame('C', 110), frame('P', 210), frame('B', 310)];

test('generated safe atomic strips retain concrete safe flags', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 332}), (captureAt) => {
      const strip = [frame('A', captureAt), frame('A', captureAt + 333), frame('A', captureAt + 666), frame('B', 999)];
      expect(classify(strip)).toEqual({
        exposed: false,
        intermediate: false,
        captureCompletedBeforeDeadline: true,
        finalFrameObserved: true
      });
    }),
    {numRuns: fastCheckRunCount(), seed: 424_001}
  );
});

test('generated intermediate checkpoint hashes produce concrete exposed flags', () => {
  fc.assert(
    fc.property(fc.constantFrom('C', 'D'), (clearHash) => {
      const strip = [frame('A', 10), frame(clearHash, 100), frame('A', 200), frame('B', 999)];
      expect(classify(strip)).toEqual({
        exposed: true,
        intermediate: true,
        captureCompletedBeforeDeadline: true,
        finalFrameObserved: true
      });
    }),
    {numRuns: fastCheckRunCount(), seed: 424_005}
  );
});

test('comparison rejects every generated endpoint mismatch', () => {
  const endpoints = fc.tuple(fc.constantFrom('C', 'D'), fc.constantFrom('E', 'F'));
  fc.assert(
    fc.property(endpoints, ([start, end]) => {
      const sync: Picture[] = [frame(start, 10), frame('A', 110), frame('A', 210), frame(end, 310)];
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
        frame('A', 10),
        frame(clear, clearElapsed),
        frame(partial, partialElapsed),
        frame('B', 500)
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
        frame('A', 10),
        frame('A', clearElapsed),
        frame('A', partialElapsed),
        frame('B', finalElapsed)
      ];
      expect(() => verifyPair(control, sync, true)).toThrow('window');
    }),
    {numRuns: fastCheckRunCount(), seed: 424_004}
  );
});
