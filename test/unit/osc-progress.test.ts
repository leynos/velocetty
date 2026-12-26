/** @file Verify OSC progress normalization, batching and tab summary policy. */
import {expect, test} from 'bun:test';
import {ProgressDelivery} from '../../lib/progress/progress-adapter';
import {normalizeProgress, sameProgress, summarizeProgress} from '../../lib/progress/progress-state';
import type {ProgressReport} from '@shared/types/progress';

const normal = (value: number): ProgressReport => ({kind: 'normal', value});

test('normalizes all states and ignores invalid input without changing progress', () => {
  expect(normalizeProgress({state: 0, value: 999})).toEqual({kind: 'clear'});
  expect(normalizeProgress({state: 1, value: 35})).toEqual({kind: 'report', report: {kind: 'normal', value: 35}});
  expect(normalizeProgress({state: 2, value: 0})).toEqual({kind: 'report', report: {kind: 'error'}});
  expect(normalizeProgress({state: 3, value: 80})).toEqual({kind: 'report', report: {kind: 'indeterminate'}});
  expect(normalizeProgress({state: 4, value: 80})).toEqual({kind: 'report', report: {kind: 'paused'}});
  for (const state of [-1, 5, 1.2, Number.NaN]) expect(normalizeProgress({state, value: 10})).toEqual({kind: 'ignore'});
  for (const value of [-1, 101, 1.2, Number.NaN])
    expect(normalizeProgress({state: 1, value})).toEqual({kind: 'ignore'});
});

test('summarizes concurrent panes conservatively and removes a cleared report', () => {
  expect(summarizeProgress([null, null])).toBeNull();
  expect(summarizeProgress([normal(80), normal(35), null])).toEqual({
    kind: 'normal',
    value: 35,
    paneCount: 3,
    reportedCount: 2
  });
  expect(summarizeProgress([normal(80), {kind: 'indeterminate'}])).toEqual({
    kind: 'indeterminate',
    paneCount: 2,
    reportedCount: 2
  });
  expect(summarizeProgress([normal(80), {kind: 'paused'}, {kind: 'error'}])).toEqual({
    kind: 'error',
    paneCount: 3,
    reportedCount: 3
  });
  expect(summarizeProgress([normal(80), null])).toEqual({
    kind: 'normal',
    value: 80,
    paneCount: 2,
    reportedCount: 1
  });
});

test('coalesces rapid updates and cancels pending state on disposal', () => {
  const published: (ProgressReport | null)[] = [];
  const delivery = new ProgressDelivery((report) => published.push(report));
  for (let value = 0; value <= 100; value++) delivery.accept({state: 1, value});
  delivery.flush();
  expect(published).toEqual([{kind: 'normal', value: 100}]);
  delivery.accept({state: 1, value: 15});
  delivery.accept({state: 0, value: 0});
  delivery.flush();
  expect(published).toEqual([{kind: 'normal', value: 100}, null]);
  delivery.accept({state: 1, value: 44});
  delivery.dispose();
  delivery.flush();
  expect(published).toHaveLength(2);
});

test('deduplicates only equal session reports', () => {
  expect(sameProgress(null, null)).toBe(true);
  expect(sameProgress(null, normal(35))).toBe(false);
  expect(sameProgress(normal(35), normal(35))).toBe(true);
  expect(sameProgress(normal(35), normal(36))).toBe(false);
  expect(sameProgress({kind: 'paused'}, {kind: 'paused'})).toBe(true);
  expect(sameProgress({kind: 'paused'}, {kind: 'error'})).toBe(false);
});
