/**
 * @file Drive the PTY and collect scrolling-region observations.
 * Each cycle returns captures to the report writer, including any incomplete measurement.
 */
import type {Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {withProbe} from '../probe-handle';
import type {Delivery} from './delivery';
import type {PixelCapture} from './pixel-capture';
import {buildScrollingRegionTrace, geometry} from './oracle';
import {inkRows, PictureError, measurePicture} from './pixels';
import {observeCheckpoint, replay} from './verdict';

const steps = buildScrollingRegionTrace();

/** Example: wait for paint after delivering a checkpoint. */
export async function twoFrames(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

/** Example: clear parser measurements before the next cycle. */
export async function resetTerminal(page: Page) {
  const size = await withProbe(page, ({term, writes, frames}) => {
    term.resize(12, 8);
    term.reset();
    writes.length = 0;
    frames.length = 0;
    return {columns: term.cols, rows: term.rows};
  });
  if (size.columns !== geometry.columns || size.rows !== geometry.rows)
    throw new Error('Region probe requires a 12 by 8 grid');
  await twoFrames(page);
}

export type CyclePorts = Readonly<{
  delivery: Delivery;
  capture: PixelCapture;
  snapshot: Parameters<typeof observeCheckpoint>[1];
  reset: () => Promise<void>;
  settle: () => Promise<void>;
}>;

/** Example: wait for the PTY marker to be parsed and visibly painted before resetting the grid. */
export async function prepare(page: Page, {delivery, capture, reset}: CyclePorts) {
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText(
    'stty -echo -opost; while true; do if test -f "$HOME/go"; then cat "$HOME/block"; rm "$HOME/go"; fi; sleep 0.02; done'
  );
  await page.keyboard.press('Enter');
  await delivery.handshake();
  await reset();
  const marker = Buffer.from('\x1B[?25l\x1B[2J\x1B[HREADY');
  await delivery.deliver(marker, marker.length);
  let last: Buffer | undefined;
  try {
    await waitForCondition(
      async () => {
        const row = await withProbe(page, ({term}) =>
          term.buffer.active.getLine(term.buffer.active.baseY)?.translateToString(true)
        );
        if (row !== 'READY') return false;
        last = await capture.captureScreen();
        return inkRows(await capture.decode(last)).filter(Boolean).length >= 4;
      },
      10_000,
      'PTY marker did not paint'
    );
  } catch (error) {
    if (last) throw new PictureError('readiness', last, error);
    throw error;
  }
}

/** Example: a negative cycle number delivers the unsplit trace. */
export async function runCycle({delivery, capture, snapshot, reset, settle}: CyclePorts, cycle: number) {
  await reset();
  let delivered: Buffer = Buffer.alloc(0);
  return replay(steps, async (step, metrics) => {
    delivered = await delivery.deliverChunks(step, cycle, delivered);
    await settle();
    return observeCheckpoint(delivered, snapshot, async () => {
      const png = await capture.captureScreen();
      return measurePicture(step, png, capture.decode, metrics);
    });
  });
}
