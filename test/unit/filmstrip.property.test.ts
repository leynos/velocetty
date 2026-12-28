/**
 * @file Exercise classifier invariants over generated filmstrip observations.
 * Concrete expected outcomes keep the properties independent of the formulas
 * implemented by filmstrip.ts while exploring capture times and frame labels.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {pollForStableFinal} from '../replay/filmstrip-capture';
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

test('generated atomic and intermediate strips retain their concrete flags', () => {
  const early = fc.integer({min: 0, max: 332});
  const exposedHash = fc.constantFrom('C', 'D');
  fc.assert(
    fc.property(early, exposedHash, (captureAt, clearHash) => {
      const initial = frame('A', captureAt);
      const partial = frame('A', captureAt + 666);
      const final = frame('B', 999);
      const timely = {captureCompletedBeforeDeadline: true, finalFrameObserved: true};
      const atomic = [initial, frame('A', captureAt + 333), partial, final];
      expect(classify(atomic)).toEqual({...timely, exposed: false, intermediate: false});
      const interrupted = [initial, frame(clearHash, captureAt + 333), partial, final];
      expect(classify(interrupted)).toEqual({...timely, exposed: true, intermediate: true});
    }),
    {numRuns: fastCheckRunCount(), seed: 424_001}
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

test('only a consecutive matching pair with a timely first capture qualifies', async () => {
  const observation = fc.record({hash, matches: fc.boolean(), delay: fc.integer({min: 1, max: 600})});
  await fc.assert(
    fc.asyncProperty(fc.array(observation, {maxLength: 20}), async (entries) => {
      let elapsed = 0;
      const frames = entries.map(({hash, matches, delay}) => {
        elapsed += delay;
        return {hash, matches, captureCompletedAtMs: elapsed};
      });
      frames.push({hash: 'A', matches: false, captureCompletedAtMs: elapsed + 1000});
      const expected = frames.findIndex((current, index) => {
        const previous = frames[index - 1];
        return (
          index > 0 &&
          previous.captureCompletedAtMs < 1000 &&
          previous.matches &&
          current.matches &&
          previous.hash === current.hash
        );
      });
      let calls = 0;
      const result = await pollForStableFinal(
        async () => frames[calls++],
        (entry) => entry.matches,
        1000
      );
      expect(result.finalFrameObserved).toBe(expected !== -1);
      if (expected === -1) {
        expect(frames.find((entry) => entry.captureCompletedAtMs >= 1000)).toBe(result.frame);
        return;
      }
      expect(result.firstMatchingFrame).toBe(frames[expected - 1]);
      expect(result.frame).toBe(frames[expected]);
    }),
    {seed: 3_452_026, numRuns: fastCheckRunCount()}
  );
});
