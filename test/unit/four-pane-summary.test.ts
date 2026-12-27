/** @file Ensure empty samples stay absent and percentiles use nearest rank. */
import {expect, test} from 'bun:test';
import {distribution} from '../replay/four-pane/telemetry';
test('a missing observation cannot produce zero latency', () => {
  expect(distribution([])).toEqual({count: 0});
});
test('rank an unsorted sample without changing event order', () => {
  const samples = Array.from({length: 100}, (_, i) => 100 - i);
  expect(distribution(samples)).toEqual({count: 100, p50: 50, p95: 95, p99: 99});
  expect(samples[0]).toBe(100);
});
