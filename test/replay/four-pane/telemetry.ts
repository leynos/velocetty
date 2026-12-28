/** @file Measure renderer frames and bytes submitted to each parser without retaining PTY content. */
import type {Page} from 'playwright';
import {registerPaneTerminals} from './observe';

type Meter = {pending: number; peak: number; callbacks: number[]};
declare global {
  var fourPaneStats: {frames: number[]; meters: Meter[]};
}

/** Example: install after the four independent Bash sentinels have appeared. */
export async function instrument(page: Page) {
  await registerPaneTerminals(page);
  await page.evaluate(() => {
    const stats: typeof globalThis.fourPaneStats = {frames: [], meters: []};
    globalThis.fourPaneStats = stats;
    let last = performance.now();
    function tick(now: number) {
      stats.frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
  const panes = await page.locator('.term_wrapper').all();
  for (const pane of panes.slice(0, 4)) await pane.evaluate(attach);
}

export function attach(element: Element) {
  const term = globalThis.measuredPanes?.get(element);
  if (!term) throw new Error('Missing parser');
  const meter: Meter = {pending: 0, peak: 0, callbacks: []};
  globalThis.fourPaneStats.meters.push(meter);
  const write = term.write.bind(term);
  const encoder = new TextEncoder();
  term.write = (data, callback) => {
    const size = data instanceof Uint8Array ? data.byteLength : encoder.encode(data).byteLength;
    meter.pending += size;
    meter.peak = Math.max(meter.peak, meter.pending);
    const start = performance.now();
    write(data, () => {
      meter.callbacks.push(performance.now() - start);
      meter.pending -= size;
      callback?.();
    });
  };
}

/** Example: summarize wall-clock observations without counting an empty series as zero latency. */
export function distribution(samples: readonly number[]) {
  if (samples.length === 0) return {count: 0};
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1];
  return {count: samples.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99)};
}

/** Take and reset one interval so memory usage is independent of run duration. */
export async function takeIntervalSnapshot(page: Page) {
  const snapshot = await page.evaluate(() => {
    const stats = globalThis.fourPaneStats;
    const frames = stats.frames.splice(0);
    const meters = stats.meters.map((meter) => {
      const record = {pending: meter.pending, peak: meter.peak, lag: meter.callbacks.splice(0)};
      meter.peak = meter.pending;
      return record;
    });
    return {frames, meters};
  });
  return {
    frames: distribution(snapshot.frames),
    panes: snapshot.meters.map(({pending, peak, lag}) => ({pending, peak, lag: distribution(lag)}))
  };
}
