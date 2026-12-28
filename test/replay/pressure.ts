/**
 * @file Sample the mounted renderer independently of asynchronous main-process telemetry.
 * recovery.ts uses contexts.ts during delivery and restore to check the one-slot limit and
 * require evidence of eviction under split-pane pressure.
 */
import type {Page} from 'playwright';
import type {RecoveryMode} from './surfaces';
import {liveContexts} from './contexts';

type Pressure = {
  mode: RecoveryMode;
  panes: number;
  contexts: number;
  restoredContexts: number;
  counts: number[];
  restoreCounts?: number[];
  sampledPeak?: number;
  evictions: number;
};

/** Example: assertPressure(report) rejects a second live WebGL pane in the one-slot test. */
export function assertPressure({
  mode,
  panes,
  contexts,
  restoredContexts,
  counts,
  restoreCounts = [],
  sampledPeak = 0,
  evictions
}: Pressure) {
  if (Math.max(sampledPeak, contexts, ...counts, ...restoreCounts, restoredContexts) > 1)
    throw new Error('Live WebGL cap exceeded');
  if (restoredContexts !== 1) throw new Error('WebGL recovery failed');
  if (mode === 'over-pool') requireEviction(panes, contexts, evictions);
}

function requireEviction(panes: number, contexts: number, evictions: number) {
  if (panes < 2) throw new Error('Second visible pane missing');
  if (contexts !== 1) throw new Error('No live WebGL context under pressure');
  if (evictions < 1) throw new Error('No WebGL eviction reported');
}

export type ContextSeries = {counts: number[]; peak: number; observations: number};

/** Example: retainCount(series, 2) preserves late peaks even after the first 120 samples. */
export function retainCount(series: ContextSeries, count: number) {
  series.observations += 1;
  series.peak = Math.max(series.peak, count);
  if (series.counts.length < 120) series.counts.push(count);
}

/** Example: sampleContexts(page, delivery) samples through completion while bounding stored observations. */
export async function sampleContexts<T>(page: Page, operation: Promise<T>) {
  let done = false;
  const settled = operation.finally(() => {
    done = true;
  });
  const sample = async () => {
    const series: ContextSeries = {counts: [], peak: 0, observations: 0};
    do {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      retainCount(series, await liveContexts(page));
    } while (!done);
    return series;
  };
  const [schedule, series] = await Promise.all([settled, sample()]);
  return {schedule, ...series};
}
