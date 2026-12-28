/** @file Check per-pane output progress across repeated four-workload samples. */
import {expect, test} from 'bun:test';
import {createWorkloadContinuity, recordWorkloadProgress, workloadIdleLimitMs} from '../replay/four-pane/continuity';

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
