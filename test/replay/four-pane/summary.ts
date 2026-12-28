/** @file Aggregate bounded interval counters without keeping PTY contents or whole-run parser traces. */
import type {resources} from './resources';
import {distribution, type takeIntervalSnapshot} from './telemetry';

type Sample = {
  memory: Omit<Awaited<ReturnType<typeof resources>>, 'workingSetKiB'> & {
    workingSetKiB: readonly (number | null)[];
  };
  contexts: number;
  metrics: Awaited<ReturnType<typeof takeIntervalSnapshot>>;
};

function sum(values: readonly (number | null)[]) {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

/** Example: counters(sample) retains byte and memory totals but excludes pane text. */
export function counters({memory, contexts, metrics}: Sample) {
  return {
    contexts,
    residentKiB: sum(memory.residentKiB),
    workingSetKiB: sum(memory.workingSetKiB),
    mainHeap: memory.mainHeap,
    rendererHeap: memory.rendererHeap,
    batchBytes: sum(memory.batchBytes),
    frames: metrics.frames.p95,
    panes: metrics.panes.map(({peak, lag}) => ({peak, p95: lag.p95}))
  };
}

function available(values: (number | null | undefined)[]) {
  return distribution(values.filter((value) => value !== null && value !== undefined));
}

/** Example: summarize([counters(sample)]) distinguishes missing observations from zero pending bytes. */
export function summarize(points: ReturnType<typeof counters>[]) {
  return {
    contexts: distribution(points.map((p) => p.contexts)),
    residentKiB: available(points.map((p) => p.residentKiB)),
    workingSetKiB: available(points.map((p) => p.workingSetKiB)),
    mainHeap: available(points.map((p) => p.mainHeap)),
    rendererHeap: available(points.map((p) => p.rendererHeap)),
    batchBytes: available(points.map((p) => p.batchBytes)),
    frameIntervalP95: available(points.map((p) => p.frames)),
    panes: [0, 1, 2, 3].map((i) => ({
      parserIntervalP95: available(points.map((p) => p.panes[i].p95)),
      peakPendingBytes: available(points.map((p) => p.panes[i].peak))
    }))
  };
}
