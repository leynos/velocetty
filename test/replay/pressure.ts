/**
 * @file Sample the mounted renderer independently of asynchronous main-process telemetry.
 * recovery.ts uses contexts.ts during delivery and restore to check the one-slot limit and
 * require evidence of eviction under split-pane pressure.
 */

import type {Pair} from './settled-contexts';

export type ContextSeries = {counts: number[]; peak: number; observations: number};

/** Example: retainCount(series, 2) preserves late peaks even after the first 120 samples. */
export function retainCount(series: ContextSeries, count: number) {
  series.observations += 1;
  series.peak = Math.max(series.peak, count);
  if (series.counts.length < 120) series.counts.push(count);
}

/** Example: retain the peak even if it occurred after the last stored count. */
export const sampledPeak = (initial: number, delivery: number, restore: number, pairs: readonly Pair[]) =>
  Math.max(initial, delivery, restore, ...pairs.map(({mounted}) => mounted));

/** Example: sampleContexts(delivery, retain, read) keeps partial measurements if delivery rejects. */
export async function sampleContexts<T>(
  operation: Promise<T>,
  retain: (count: number) => void,
  read: () => Promise<number>
) {
  const series: ContextSeries = {counts: [], peak: 0, observations: 0};
  let done = false;
  const settled = operation.finally(() => {
    done = true;
  });
  const sample = async () => {
    do {
      const count = await read();
      retainCount(series, count);
      retain(count);
    } while (!done);
  };
  const [schedule] = await Promise.all([settled, sample()]);
  return {schedule, ...series};
}
