/**
 * @file Sample the mounted renderer independently of asynchronous main-process telemetry.
 * recovery.ts uses contexts.ts during delivery to check the one-slot limit and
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
  evictions: number;
};

/** Example: assertPressure(report) rejects a second live WebGL pane in the one-slot test. */
export function assertPressure({mode, panes, contexts, restoredContexts, counts, evictions}: Pressure) {
  if (Math.max(contexts, ...counts, restoredContexts) > 1) throw new Error('Live WebGL cap exceeded');
  if (restoredContexts !== 1) throw new Error('WebGL recovery failed');
  if (mode === 'over-pool') requireEviction(panes, contexts, evictions);
}

function requireEviction(panes: number, contexts: number, evictions: number) {
  if (panes < 2) throw new Error('Second visible pane missing');
  if (contexts !== 1) throw new Error('No live WebGL context under pressure');
  if (evictions < 1) throw new Error('No WebGL eviction reported');
}

/** Example: sampleContexts(page, delivery) records at most 120 mounted context counts during delivery. */
export async function sampleContexts<T>(page: Page, delivery: Promise<T>) {
  let done = false;
  const settled = delivery.finally(() => {
    done = true;
  });
  const sample = async () => {
    const counts = [];
    do {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      counts.push(await liveContexts(page));
    } while (!done && counts.length < 120);
    return counts;
  };
  const [schedule, counts] = await Promise.all([settled, sample()]);
  return {schedule, counts};
}
