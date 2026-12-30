/** @file Check immutable output continuity across repeated four-workload samples. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {
  createWorkloadContinuity,
  nextWorkloadContinuity,
  requireWorkloadProgress,
  workloadIdleLimitMs,
  WorkloadStallError,
  workloadNames
} from '../replay/four-pane/continuity';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

test('new output resets only that workload idle timer', () => {
  const initial = createWorkloadContinuity();
  const first = nextWorkloadContinuity(initial, [1, 1, 1, 1], 0);
  const second = nextWorkloadContinuity(first.tracker, [4, 0, 0, 0], workloadIdleLimitMs);
  expect(second.stalled).toEqual(['Notcurses', 'Chafa', 'dashboard']);
  const third = nextWorkloadContinuity(second.tracker, [0, 1, 0, 0], workloadIdleLimitMs + 10_000);
  expect(third.stalled).toEqual(['Chafa', 'dashboard']);
  expect(third.tracker.lastOutputAtMs).toEqual([workloadIdleLimitMs, workloadIdleLimitMs + 10_000, 0, 0]);
});

test('the stalled-name query leaves its input tracker unchanged', () => {
  const tracker = {lastOutputAtMs: [1000, 2000, 3000, 4000]};
  const before = structuredClone(tracker);
  const result = nextWorkloadContinuity(tracker, [8, 0, 0, 0], 32_000);
  expect(result.stalled).toEqual(['Notcurses']);
  expect(tracker).toEqual(before);
  expect(result.tracker.lastOutputAtMs).toEqual([32_000, 2000, 3000, 4000]);
});

test('continuity rejects malformed pane samples and trackers', () => {
  const tracker = createWorkloadContinuity();
  expect(() => nextWorkloadContinuity(tracker, [1, 2, 3], 0)).toThrow('four workloads');
  expect(() => nextWorkloadContinuity(tracker, [1, -1, 3, 4], 0)).toThrow('byte count');
  expect(() => nextWorkloadContinuity(tracker, [1, 2, 3, 4], Number.NaN)).toThrow('observation time');
  expect(() => nextWorkloadContinuity({...tracker, lastOutputAtMs: [0]}, [1, 2, 3, 4], 0)).toThrow('one output time');
  expect(() => nextWorkloadContinuity(tracker, [1, 2, 3, 4], 0, [0, 0, Number.NaN, 0])).toThrow('idle duration');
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
      let elapsedMs = 0;
      let tracker = createWorkloadContinuity();
      const expectedLastOutputAtMs = workloadNames.map(() => 0);
      for (const observation of history) {
        elapsedMs += observation.elapsedDeltaMs;
        const previous = tracker;
        const expectedStalled = workloadNames.filter((_name, workloadIndex) => {
          if ((observation.bytes[workloadIndex] ?? 0) > 0) expectedLastOutputAtMs[workloadIndex] = elapsedMs;
          const lastOutput = expectedLastOutputAtMs[workloadIndex] ?? 0;
          return elapsedMs - lastOutput >= workloadIdleLimitMs;
        });
        const result = nextWorkloadContinuity(tracker, observation.bytes, elapsedMs);
        expect(result.stalled).toEqual(expectedStalled);
        expect(previous).toBe(tracker);
        expect(result.tracker.lastOutputAtMs).toEqual(expectedLastOutputAtMs);
        tracker = result.tracker;
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('a late write cannot hide a stall inside a long observation interval', () => {
  const result = nextWorkloadContinuity(createWorkloadContinuity(), [1, 2, 3, 4], 35_000, [30_000, 29_999, 0, 31_000]);
  expect(result.stalled).toEqual(['recap', 'dashboard']);
  const next = nextWorkloadContinuity(result.tracker, [0, 0, 0, 0], 40_000);
  expect(next.stalled).toEqual([]);
});

test('the command returns the next tracker so callers store the state transition', () => {
  const tracker = createWorkloadContinuity();
  const next = requireWorkloadProgress(
    tracker,
    workloadNames.map((_name, index) => ({bytesSubmitted: index === 0 ? 1 : 0, peakIdleMs: 0})),
    10_000
  );
  expect(tracker.lastOutputAtMs).toEqual([0, 0, 0, 0]);
  expect(next.lastOutputAtMs).toEqual([10_000, 0, 0, 0]);
});

test('an empty final drain follows recent output from every pane', () => {
  const recent = requireWorkloadProgress(
    createWorkloadContinuity(),
    workloadNames.map(() => ({bytesSubmitted: 1, peakIdleMs: 0})),
    35_000
  );
  const final = requireWorkloadProgress(
    recent,
    workloadNames.map(() => ({bytesSubmitted: 0, peakIdleMs: 5})),
    35_005
  );
  expect(final.lastOutputAtMs).toEqual(recent.lastOutputAtMs);
});

for (const lateWrite of [true, false]) {
  test(`dashboard stalls at the limit with late write ${lateWrite}`, () => {
    const panes = workloadNames.map((name) =>
      name === 'dashboard'
        ? {bytesSubmitted: Number(lateWrite), peakIdleMs: lateWrite ? workloadIdleLimitMs : 0}
        : {bytesSubmitted: 1, peakIdleMs: 0}
    );
    const drain = () => requireWorkloadProgress(createWorkloadContinuity(), panes, workloadIdleLimitMs);
    expect(drain).toThrow(WorkloadStallError);
    expect(drain).toThrow('Workload output stalled for dashboard');
  });
}
