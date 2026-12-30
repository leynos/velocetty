/** @file Exercise four-pane measurement invariants over bounded generated inputs. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {distribution} from '../replay/four-pane/telemetry';
import {nativeArea} from '../replay/four-pane/captures';
import {counters, summarize} from '../replay/four-pane/summary';
import {sampleDue} from '../replay/four-pane/qualification';
import {rssKiB} from '../replay/four-pane/resources';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const options = {numRuns: fastCheckRunCount()};

test('nearest ranks are ordered input members without mutating the sample', () => {
  const numbers = fc.integer({min: -100_000, max: 100_000});
  const series = fc.array(numbers, {minLength: 1, maxLength: 200});
  fc.assert(
    fc.property(series, (samples) => {
      const before = [...samples];
      const result = distribution(samples);
      const p50 = result.p50 ?? Number.NaN;
      const p95 = result.p95 ?? Number.NaN;
      const p99 = result.p99 ?? Number.NaN;
      const sorted = samples.toSorted((a, b) => a - b);
      for (const [percent, rank] of [
        [50, p50],
        [95, p95],
        [99, p99]
      ] as const) {
        expect(rank).toBe(sorted[Math.floor((percent * sorted.length - 1) / 100)]);
      }
      expect(result.count).toBe(samples.length);
      expect(Number.isNaN(p50)).toBe(false);
      expect(Number.isNaN(p95)).toBe(false);
      expect(Number.isNaN(p99)).toBe(false);
      expect(p50).toBeLessThanOrEqual(p95);
      expect(p95).toBeLessThanOrEqual(p99);
      for (const rank of [p50, p95, p99]) expect(samples).toContain(rank);
      expect(samples).toEqual(before);
    }),
    options
  );
});

test('adjacent zoomed crops share a non-negative integer edge', () => {
  const positive = fc.integer({min: 0, max: 10_000});
  fc.assert(
    fc.property(positive, positive, positive, positive, fc.integer({min: 1, max: 40}), (x, y, width, height, scale) => {
      const zoom = scale / 10;
      const left = nativeArea({x: x / 4, y: y / 4, width: width / 4, height: height / 4}, zoom);
      const right = nativeArea({x: (x + width) / 4, y: y / 4, width: 1, height: height / 4}, zoom);
      expect(left.x + left.width).toBe(right.x);
      for (const value of [...Object.values(left), ...Object.values(right)]) {
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
      }
    }),
    options
  );
});

test('counter totals are absent exactly when an input member is absent', () => {
  const value = fc.option(fc.nat({max: 100_000}), {nil: null});
  const series = fc.array(value, {maxLength: 12});
  fc.assert(
    fc.property(series, (values) => {
      const memory = {
        processes: [],
        residentKiB: values,
        rssErrors: [],
        workingSetKiB: values,
        batchBytes: values,
        mainHeap: 1,
        rendererHeap: 2
      };
      const metrics = {
        frames: {count: 0},
        panes: Array.from({length: 4}, () => ({
          pendingParserBytes: 0,
          peakParserBytes: 0,
          peakIdleMs: 0,
          bytesSubmitted: 0,
          callbackLatencyMs: {count: 0}
        }))
      };
      const point = counters({memory, contexts: 0, metrics});
      const expected = values.includes(null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      expect(point.residentKiB).toBe(expected);
      expect(point.workingSetKiB).toBe(expected);
      expect(point.mainProcessPendingBatchBytes).toBe(expected);
      expect(summarize([point]).residentKiB.count).toBe(expected === null ? 0 : 1);
    }),
    options
  );
});

test('sample deadlines exclude both boundaries independently', () => {
  const runs = fc.constantFrom(
    {seconds: 1, lastStep: 0, lastMs: 999},
    {seconds: 10, lastStep: 0, lastMs: 9999},
    {seconds: 11, lastStep: 1, lastMs: 10_999},
    {seconds: 1800, lastStep: 179, lastMs: 1_799_999}
  );
  fc.assert(
    fc.property(runs, fc.nat({max: 500}), ({seconds, lastStep, lastMs}, offset) => {
      expect(sampleDue({seconds, step: lastStep, elapsed: lastMs})).toBe(true);
      expect(sampleDue({seconds, step: lastStep + 1 + offset, elapsed: 0})).toBe(false);
      expect(sampleDue({seconds, step: 0, elapsed: lastMs + 1 + offset})).toBe(false);
    }),
    options
  );
});

test('Linux RSS parser returns every non-negative integer sample', () => {
  fc.assert(
    fc.property(fc.nat({max: 1_000_000_000}), (value) => {
      expect(rssKiB(`VmRSS:\t${value} kB\n`)).toBe(value);
    }),
    options
  );
});
