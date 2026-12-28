/** @file Ensure empty samples stay absent and percentiles use nearest rank. */
import {expect, test} from 'bun:test';
import {distribution} from '../replay/four-pane/telemetry';
import {nativeArea} from '../replay/four-pane/captures';
import {observedChange} from '../replay/four-pane/interaction';
import {
  requirePanes,
  requireRecovery,
  requireTransition,
  runningWorkloads,
  sampleDue
} from '../replay/four-pane/qualification';
import {rssKiB} from '../replay/four-pane/resources';
import {counters, summarize} from '../replay/four-pane/summary';

test('a missing observation cannot produce zero latency', () => {
  expect(distribution([])).toEqual({count: 0});
});
test('rank an unsorted sample without changing event order', () => {
  const samples = Array.from({length: 100}, (_, i) => 100 - i);
  expect(distribution(samples)).toEqual({count: 100, p50: 50, p95: 95, p99: 99});
  expect(samples[0]).toBe(100);
});

test('browser zoom maps both edges of a crop to content coordinates', () => {
  const left = nativeArea({x: 100.25, y: 1, width: 10.25, height: 10}, 1.2);
  const right = nativeArea({x: 110.5, y: 1, width: 20, height: 10}, 1.2);
  expect(left).toEqual({x: 120, y: 1, width: 13, height: 12});
  expect(left.x + left.width).toBe(right.x);
  expect(() => nativeArea({x: -10, y: 0, width: 10, height: 10}, 1)).toThrow('Negative');
});

test('a presentation requires changed pixels and stable geometry', () => {
  const before = {sliding: false, area: {x: 20, y: 80, width: 100, height: 12}};
  const after = {...before, sliding: true};
  expect(observedChange(before, after, true)).toBe(true);
  expect(observedChange(before, after, false)).toBe(false);
  expect(observedChange(after, after, true)).toBe(false);
  expect(observedChange(before, before, true)).toBe(false);
  expect(observedChange(before, {...after, area: {...after.area, y: 81}}, true)).toBe(false);
});

test('counter mapping retains missing totals and each pane lag before summarization', () => {
  const memory = {
    processes: [],
    residentKiB: [10, null, 30],
    workingSetKiB: [20, null, 40],
    batchBytes: [1, null, 3],
    mainHeap: 11,
    rendererHeap: 12
  };
  const metrics = {
    frames: {count: 3, p50: 5, p95: 9, p99: 10},
    panes: [0, 1, 2, 3].map((index) => ({
      pending: index,
      peak: index + 5,
      lag: {count: 2, p50: index, p95: index + 10, p99: index + 11}
    }))
  };
  const missing = counters({memory, contexts: 2, metrics});
  expect(missing).toMatchObject({residentKiB: null, workingSetKiB: null, batchBytes: null, frames: 9});
  expect(missing.panes).toEqual([0, 1, 2, 3].map((index) => ({peak: index + 5, p95: index + 10})));
  const complete = counters({
    memory: {...memory, residentKiB: [10, 20, 30], workingSetKiB: [20, 30, 40], batchBytes: [1, 2, 3]},
    contexts: 2,
    metrics
  });
  expect(complete).toMatchObject({residentKiB: 60, workingSetKiB: 90, batchBytes: 6});
  const result = summarize([missing, complete]);
  expect(result.residentKiB).toEqual({count: 1, p50: 60, p95: 60, p99: 60});
  expect(result.frameIntervalP95).toEqual({count: 2, p50: 9, p95: 9, p99: 9});
  expect(result.panes[3].parserIntervalP95).toEqual({count: 2, p50: 13, p95: 13, p99: 13});
});

test('reject missing work, unknown renderers, over-cap contexts and partial recovery', () => {
  const markers = ['▘▝▖▗', 'notcurses-demo', 'BAUD-CHAFA-2', 'EffectRegistry Demo'];
  const panes = markers.map((line) => ({lines: [line], webgl: false, canvas: false, dom: true}));
  expect(runningWorkloads(panes)).toBe(true);
  expect(runningWorkloads(panes.slice(0, 3))).toBe(false);
  expect(runningWorkloads(panes.toReversed())).toBe(false);
  expect(() => requirePanes(panes, 2)).not.toThrow();
  expect(() => requirePanes(panes, 3)).toThrow('context');
  panes[3].dom = false;
  expect(() => requirePanes(panes, 1)).toThrow('renderer');
  expect(() => requireRecovery([true, true, true, false])).toThrow('recover');
  expect(() => requireRecovery([true, true, true])).toThrow('recover');
});

test('a wakeup just before the duration limit cannot trigger an extra transition', () => {
  expect(sampleDue({step: 179, elapsed: 1_790_000, seconds: 1800})).toBe(true);
  expect(sampleDue({step: 180, elapsed: 1_799_999.99, seconds: 1800})).toBe(false);
  expect(sampleDue({step: 179, elapsed: 1_801_000, seconds: 1800})).toBe(false);
  const divider = {before: '50', after: '52'};
  expect(() => requireTransition({divider, minimized: false})).toThrow('Minimization');
  expect(() => requireTransition({divider, minimized: true})).not.toThrow();
  expect(() => requireTransition({divider: {before: '50', after: '50'}, minimized: true})).toThrow('move');
});

test('missing RSS and parser observations stay out of performance distributions', () => {
  expect(rssKiB('Name: x\nVmRSS:\t123 kB\n')).toBe(123);
  expect(rssKiB('VmSize: 77 kB\n')).toBeNull();
  const point = {
    contexts: 0,
    residentKiB: null,
    workingSetKiB: 100,
    mainHeap: 1,
    rendererHeap: 2,
    batchBytes: 0,
    frames: 21,
    panes: Array.from({length: 4}, () => ({peak: 12, p95: undefined}))
  };
  const result = summarize([point]);
  expect(result.residentKiB).toEqual({count: 0});
  expect(result.panes[3].parserIntervalP95).toEqual({count: 0});
  expect(result.batchBytes).toEqual({count: 1, p50: 0, p95: 0, p99: 0});
});
