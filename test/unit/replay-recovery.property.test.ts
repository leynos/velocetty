/** @file Check the recovery evidence against complete generated observation histories. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {assertPressure, retainCount, type ContextSeries} from '../replay/pressure';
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

test('the first stable triple determines the final environment', async () => {
  const sequence = fc.array(fc.integer({min: 0, max: 1}), {minLength: 12, maxLength: 12});
  await fc.assert(
    fc.asyncProperty(sequence, fc.constantFrom('mounted', 'reported', 'unownedWebGL'), async (values, key) => {
      const pairs = values.map((value) => ({mounted: 1, reported: 1, unownedWebGL: 0, [key]: value}));
      const end = values.findIndex(
        (value, index) => index >= 2 && values[index - 2] === value && values[index - 1] === value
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
