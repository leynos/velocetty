/**
 * @file Capture terminal frames at delivery, presentation and restore boundaries.
 * The checkpoint reader and recovery driver share these boundaries to keep the two kinds of latency comparable.
 */
import type {Page} from 'playwright';
import {digest} from './digest';
import {captureUntilCurrent} from './frames';
import type {Sample} from './sample';
import {countWrites} from './probe';

/** Example: paint(page) gives Chromium a presentation opportunity. */
export async function paint(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

/** Example: picture(page) captures only the original pane, including its opacity. */
export async function picture(page: Page) {
  const clip = await page.locator('[data-e2e-restore-terminal="original"] .xterm-screen').boundingBox();
  if (!clip) throw new Error('Original terminal is not presented');
  return page.screenshot({clip, timeout: 5000});
}

/** Example: sampleDelivery(page, write, now) observes the compositor while the writer is running. */
export async function sampleDelivery<T>(page: Page, write: Promise<T>, now: () => number) {
  let done = false;
  const settled = write.finally(() => {
    done = true;
  });
  const frames = async () => {
    const samples = [];
    do {
      const frame = await picture(page);
      const writeCount = await countWrites(page);
      samples.push({hash: digest(frame), writeCount, elapsed: now() - started});
      if (done && samples.length >= 2) break;
    } while (samples.length < 8);
    return samples;
  };
  const started = now();
  const [schedule, filmstrip] = await Promise.all([settled, frames()]);
  return {schedule, filmstrip};
}

/** Example: paintAndCaptureUntilCurrent(page, hash) reads the settled frame and any preceding delayed image. */
export async function paintAndCaptureUntilCurrent(page: Page, accepted: readonly string[]) {
  return captureUntilCurrent(
    () => picture(page),
    accepted,
    () => paint(page)
  );
}

const frameReader = {paint, picture};

/**
 * Read eight paint opportunities without writing any evidence.
 * Example: consume each yielded frame in recovery order with a for-await loop.
 */
export async function* sampleRestoreFrames(
  page: Page,
  started: number,
  now: () => number,
  reader: {paint: typeof paint; picture: typeof picture} = frameReader
): AsyncGenerator<Sample> {
  for (let index = 0; index < 8; index++) {
    await reader.paint(page);
    const image = await reader.picture(page);
    yield {image, hash: digest(image), elapsed: now() - started};
  }
}
