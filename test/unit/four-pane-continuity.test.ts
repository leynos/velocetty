/** @file Check per-pane output progress across repeated four-workload samples. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {
  createWorkloadContinuity,
  recordWorkloadProgress,
  workloadIdleLimitMs,
  workloadNames
} from '../replay/four-pane/continuity';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

test('a workload that stops output while its shell stays alive becomes stalled', () => {
  const tracker = createWorkloadContinuity();
  expect(recordWorkloadProgress(tracker, [10, 20, 30, 40], 0)).toEqual([]);
  expect(recordWorkloadProgress(tracker, [10, 0, 0, 0], 10_000)).toEqual([]);
  expect(recordWorkloadProgress(tracker, [10, 0, 0, 0], 20_000)).toEqual([]);
  expect(recordWorkloadProgress(tracker, [10, 0, 0, 0], workloadIdleLimitMs)).toEqual([
    'Notcurses',
    'Chafa',
    'dashboard'
  ]);
});

test('new output resets only that workload idle timer', () => {
  const tracker = createWorkloadContinuity();
  recordWorkloadProgress(tracker, [1, 1, 1, 1], 0);
  expect(recordWorkloadProgress(tracker, [4, 0, 0, 0], workloadIdleLimitMs)).toEqual([
    'Notcurses',
    'Chafa',
    'dashboard'
  ]);
  expect(recordWorkloadProgress(tracker, [0, 1, 0, 0], workloadIdleLimitMs + 10_000)).toEqual(['Chafa', 'dashboard']);
});

test('continuity rejects malformed pane samples', () => {
  const tracker = createWorkloadContinuity();
  expect(() => recordWorkloadProgress(tracker, [1, 2, 3], 0)).toThrow('four workloads');
  expect(() => recordWorkloadProgress(tracker, [1, -1, 3, 4], 0)).toThrow('byte count');
  expect(() => recordWorkloadProgress(tracker, [1, 2, 3, 4], Number.NaN)).toThrow('observation time');
});

test('generated output histories reset only the workloads that produced bytes', () => {
  const byteCount = fc.oneof(fc.constant(0), fc.nat({max: 10_000}));
  const sample = fc.record({
    bytes: fc.tuple(byteCount, byteCount, byteCount, byteCount),
    elapsedDeltaMs: fc.integer({min: 0, max: workloadIdleLimitMs * 2})
  });
  const histories = fc.array(sample, {minLength: 1, maxLength: 40});

  fc.assert(
    fc.property(histories, (history) => {
      const timeline: {bytes: readonly number[]; elapsedMs: number}[] = [];
      let elapsedMs = 0;
      for (const next of history) {
        elapsedMs += next.elapsedDeltaMs;
        timeline.push({bytes: next.bytes, elapsedMs});
      }
      const tracker = createWorkloadContinuity();

      for (const [sampleIndex, observation] of timeline.entries()) {
        const expected = workloadNames.filter((_name, workloadIndex) => {
          let lastOutputMs = 0;
          for (const previous of timeline.slice(0, sampleIndex + 1)) {
            if ((previous.bytes[workloadIndex] ?? 0) > 0) lastOutputMs = previous.elapsedMs;
          }
          return observation.elapsedMs - lastOutputMs >= workloadIdleLimitMs;
        });

        expect(recordWorkloadProgress(tracker, observation.bytes, observation.elapsedMs)).toEqual(expected);
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('a late write does not hide a stall inside a long observation interval', () => {
  const tracker = createWorkloadContinuity();
  const bytes = [1, 2, 3, 4];
  expect(recordWorkloadProgress(tracker, bytes, 35_000, [30_000, 29_999, 0, 31_000])).toEqual(['recap', 'dashboard']);
  expect(recordWorkloadProgress(tracker, bytes, 40_000, [0, 0, 0, 0])).toEqual([]);
  expect(() => recordWorkloadProgress(tracker, bytes, 41_000, [0, 0, Number.NaN, 0])).toThrow('idle duration');
});
