/** @file Aggregate bounded interval counters without keeping PTY contents or whole-run parser traces. */
import type {resources} from './resources';
import {distribution, type readIntervalSnapshot} from './telemetry';

type Sample = {
  memory: Omit<Awaited<ReturnType<typeof resources>>, 'workingSetKiB'> & {
    workingSetKiB: readonly (number | null)[];
  };
  contexts: number;
  metrics: Awaited<ReturnType<typeof readIntervalSnapshot>>;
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
    mainProcessPendingBatchBytes: sum(memory.batchBytes),
    frameIntervalP95Ms: metrics.frames.p95,
    panes: metrics.panes.map(({peakParserBytes, callbackLatencyMs}) => ({
      parserPeakPendingBytes: peakParserBytes,
      parserCallbackP95Ms: callbackLatencyMs.p95
    }))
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
    mainProcessPendingBatchBytes: available(points.map((p) => p.mainProcessPendingBatchBytes)),
    frameIntervalP95Ms: available(points.map((p) => p.frameIntervalP95Ms)),
    panes: [0, 1, 2, 3].map((i) => ({
      parserCallbackP95Ms: available(points.map((p) => p.panes[i].parserCallbackP95Ms)),
      parserPeakPendingBytes: available(points.map((p) => p.panes[i].parserPeakPendingBytes))
    }))
  };
}

/** Example: summarizeSamples(points, [20], [30], []) reports one observed presentation. */
export function summarizeSamples(
  points: ReturnType<typeof counters>[],
  presentations: number[],
  timings: number[],
  paneReturnToViewportMs: number[]
) {
  return {
    summary: summarize(points),
    presentation: distribution(presentations),
    unobserved: timings.length - presentations.length,
    inputToTwoFrames: distribution(timings),
    paneReturnToViewportMs: distribution(paneReturnToViewportMs)
  };
}
