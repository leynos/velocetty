/**
 * @file Drive the PTY and collect scrolling-region observations.
 * Each cycle returns captures to the report writer, including any incomplete measurement.
 */
import type {Page} from 'playwright';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {withProbe} from '../probe-handle';
import {snapshot} from '../probe';
import type {PtyChannel} from './channel';
import {buildScrollingRegionTrace, geometry, stressChunks, type TraceStep} from './oracle';
import {inkRows, scaledScreen} from './pixels';
import {observeCheckpoint, replay} from './verdict';
import {PictureError, measurePicture} from './pixels';

const steps = buildScrollingRegionTrace();

async function twoFrames(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

async function resetTerminal(page: Page) {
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

async function deliver(page: Page, channel: PtyChannel, bytes: Uint8Array, expectedLength: number) {
  await channel.send(bytes);
  await waitForCondition(channel.acknowledged, 10_000, 'PTY acknowledgement missing');
  await waitForCondition(
    async () => {
      const length = await withProbe(page, ({writes}) => {
        if (writes.some((sample) => sample.lag < 0)) return -1;
        return new TextEncoder().encode(writes.map((sample) => sample.data).join('')).length;
      });
      return length >= expectedLength;
    },
    10_000,
    'Parser checkpoint timed out'
  );
}

async function captureScreen(page: Page) {
  const screen = page.locator('.term_active .xterm-screen').first();
  const box = await screen.boundingBox();
  if (!box) throw new Error('Terminal screen has no bounds');
  const scale = await page.evaluate(() => devicePixelRatio);
  return page.screenshot({clip: scaledScreen(box, scale), scale: 'device'});
}

async function decode(page: Page, png: Buffer) {
  return page.evaluate(async (encoded) => {
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);
    const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot decode screenshot pixels');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const {data, width, height} = context.getImageData(0, 0, canvas.width, canvas.height);
    return {width, height, rgba: [...data]};
  }, png.toString('base64'));
}

/** Example: wait for the PTY marker to be parsed and visibly painted before resetting the grid. */
export async function prepare(page: Page, channel: PtyChannel) {
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText(
    'stty -echo -opost; while true; do if test -f "$HOME/go"; then cat "$HOME/block"; rm "$HOME/go"; fi; sleep 0.02; done'
  );
  await page.keyboard.press('Enter');
  await channel.send(Buffer.from('REGION-PROBE'));
  await waitForCondition(channel.acknowledged, 10_000, 'PTY handshake timed out');
  await resetTerminal(page);
  const marker = Buffer.from('\x1B[?25l\x1B[2J\x1B[HREADY');
  await deliver(page, channel, marker, marker.length);
  let last: Buffer | undefined;
  try {
    await waitForCondition(
      async () => {
        const row = await withProbe(page, ({term}) =>
          term.buffer.active.getLine(term.buffer.active.baseY)?.translateToString(true)
        );
        if (row !== 'READY') return false;
        last = await captureScreen(page);
        return inkRows(await decode(page, last)).filter(Boolean).length >= 4;
      },
      10_000,
      'PTY marker did not paint'
    );
  } catch (error) {
    if (last) throw new PictureError('readiness', last, error);
    throw error;
  }
}

type DeliveryOptions = Readonly<{page: Page; channel: PtyChannel; step: TraceStep; cycle: number; prior: Buffer}>;

async function deliverChunks({page, channel, step, cycle, prior}: DeliveryOptions) {
  let delivered = prior;
  const chunks = cycle < 0 ? [step.bytes] : stressChunks(step.bytes, cycle);
  for (const chunk of chunks) {
    delivered = Buffer.concat([delivered, Buffer.from(chunk)]);
    await deliver(page, channel, chunk, delivered.length);
  }
  return delivered;
}

/** Example: a negative cycle number delivers the unsplit trace. */
export async function runCycle(page: Page, channel: PtyChannel, cycle: number) {
  await resetTerminal(page);
  let delivered: Buffer = Buffer.alloc(0);
  return replay(steps, async (step, metrics) => {
    delivered = await deliverChunks({page, channel, step, cycle, prior: delivered});
    await twoFrames(page);
    return observeCheckpoint(
      delivered,
      () => snapshot(page),
      async () => {
        const png = await captureScreen(page);
        return measurePicture(step, png, (bytes) => decode(page, bytes), metrics);
      }
    );
  });
}
