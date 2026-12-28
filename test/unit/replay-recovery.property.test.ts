/**
 * @file Check the recovery evidence against complete generated observation histories.
 * Generated histories challenge the recovery policy across transitions that a single live run cannot reliably schedule.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {assertPressure} from '../replay/recovery-verdict';
import {retainCount, type ContextSeries} from '../replay/pressure';
import {settledContexts} from '../replay/settled-contexts';
import {recoveryDecision} from '../replay/recovery';

const options = {numRuns: fastCheckRunCount(), seed: 3_422_027};
const count = fc.nat({max: 4});

test('the retained prefix, count and maximum describe the same history', () => {
  fc.assert(
    fc.property(fc.array(count, {maxLength: 300, size: 'large'}), (values) => {
      const series: ContextSeries = {counts: [], peak: 0, observations: 0};
      for (const value of values) retainCount(series, value);
      expect(series).toEqual({counts: values.slice(0, 120), peak: Math.max(0, ...values), observations: values.length});
    }),
    options
  );
});

type Observation = {mounted: number; reported: number; unownedWebGL: number};
const sameObservation = (left: Observation, right: Observation) =>
  left.mounted === right.mounted && left.reported === right.reported && left.unownedWebGL === right.unownedWebGL;

test('the first stable triple determines the final environment', async () => {
  const pair = fc.record({
    mounted: fc.nat({max: 2}),
    reported: fc.nat({max: 2}),
    unownedWebGL: fc.nat({max: 2})
  });
  const arbitrarySequence = fc.array(pair, {minLength: 12, maxLength: 12});
  const stableSequence = fc
    .tuple(fc.array(pair, {maxLength: 9}), pair)
    .map(([prefix, stable]) => [...prefix, stable, stable, stable]);
  const sequence = fc.oneof(arbitrarySequence, stableSequence);
  await fc.assert(
    fc.asyncProperty(sequence, async (pairs) => {
      const end = pairs.findIndex(
        (value, index) =>
          index >= 2 && sameObservation(pairs[index - 2], value) && sameObservation(pairs[index - 1], value)
      );
      let reads = 0;
      const result = settledContexts(
        async () => {
          const {mounted, reported, unownedWebGL} = pairs[reads++];
          return [mounted, {contexts: {current: reported, peak: 2}, unownedWebGL, read: reads}];
        },
        async () => {}
      );
      if (end === -1) {
        await expect(result).rejects.toThrow('did not settle');
        expect(reads).toBe(12);
        return;
      }
      const settled = await result;
      expect(settled.pairs).toEqual(pairs.slice(0, end + 1));
      expect(settled.environment.read).toBe(end + 1);
      expect(settled.restoredContexts).toBe(pairs[end].mounted);
    }),
    options
  );
});

test('the one-slot limit applies to delivery, restore and late peaks', () => {
  const counts = fc.array(fc.nat({max: 2}), {maxLength: 4});
  fc.assert(
    fc.property(counts, counts, fc.nat({max: 2}), (counts, restoreCounts, sampledPeak) => {
      const check = () =>
        assertPressure({
          mode: 'hidden',
          contexts: 0,
          panes: 1,
          evictions: 0,
          restoredContexts: 1,
          counts,
          restoreCounts,
          sampledPeak
        });
      if ([...counts, ...restoreCounts, sampledPeak].some((n) => n > 1))
        expect(check).toThrow('Live WebGL cap exceeded');
      else expect(check).not.toThrow();
    }),
    options
  );
});

test('latency uses the earliest matching crop in capture order', () => {
  const reference = {cells: 'ok', picture: 'current'};
  const sample = fc.record({hash: fc.constantFrom('current', 'old'), elapsed: fc.nat()});
  fc.assert(
    fc.property(fc.array(sample, {maxLength: 8}), (samples) => {
      const result = recoveryDecision(reference, reference, samples);
      const first = samples.find(({hash}) => hash === reference.picture);
      expect(result.firstCurrentSample).toBe(first ? samples.indexOf(first) : null);
      expect(result.latency).toBe(first?.elapsed ?? null);
    }),
    options
  );
});
