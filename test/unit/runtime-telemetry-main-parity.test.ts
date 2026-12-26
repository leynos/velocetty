/** @file Check both telemetry adapters against independent timing and saturation requirements. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import * as packaged from '../../app/constants/runtime-telemetry';
import * as shared from '../../shared/src/constants/runtime-telemetry';
import {BackpressureMetrics} from '../../app/runtime/output-diagnostics';
import {RestoreMetrics} from '../../lib/utils/restore-metrics';
import {increment} from '../../shared/src/telemetry-policy';

for (const policy of [packaged, shared]) {
  test(`PTY thresholds in ${policy === packaged ? 'main' : 'renderer'} follow roadmap 2.2.2`, () => {
    expect(policy.PTY_BATCH_DURATION_MS).toBe(16);
    expect(policy.PTY_BATCH_MAX_BYTES).toBe(204_800);
    expect(policy.LONG_FRAME_THRESHOLD_MS).toBe(16);
  });
}

test('restore and backpressure observations preserve finite fractional samples', () => {
  const sample = fc.oneof(fc.double(), fc.constantFrom(-Infinity, Infinity, Number.NaN, 0.25, -0, Number.MAX_VALUE));
  fc.assert(
    fc.property(fc.array(sample, {minLength: 1, maxLength: 50}), (values) => {
      const main = new BackpressureMetrics();
      const renderer = new RestoreMetrics();
      let max = 0;
      let total = 0;
      for (const value of values) {
        const metric = main.record({
          uid: 'a',
          transition: 'paused',
          producedBytes: value,
          acknowledgedBytes: 0,
          pendingBytes: value
        });
        renderer.record({kind: 'revealed', token: 1, completed: 0, target: 0, latencyMs: value});
        const expected = Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(value, 0)) : 0;
        max = Math.max(max, expected);
        total = Math.min(Number.MAX_SAFE_INTEGER, total + expected);
        expect(metric.pendingBytes).toBe(expected);
        expect(metric.producedBytes).toBe(expected);
      }
      expect(main.snapshot().pauses).toBe(values.length);
      expect(main.snapshot().peakPendingBytes).toBe(max);
      expect(renderer.snapshot().latency).toEqual({count: values.length, totalMs: total, maxMs: max});
    }),
    {seed: 360, numRuns: 250}
  );
});

test('integral counts saturate through repeated increments', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 64}), fc.integer({min: 1, max: 100}), (room, steps) => {
      let value = Number.MAX_SAFE_INTEGER - room;
      for (let i = 0; i < steps; i++) value = increment(value);
      expect(value).toBe(Number.MAX_SAFE_INTEGER - Math.max(0, room - steps));
    })
  );
});
