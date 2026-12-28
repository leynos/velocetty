/** @file Bound the dashboard response by observing its status animation and a separate Chromium crop. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {Page} from 'playwright';
import {captureAreas, type Surface, type Area} from './captures';
type Banner = {area: Area; sliding: boolean};

async function banner(page: Page): Promise<Banner> {
  const host = page.locator('.term_wrapper').nth(3);
  const screen = await host.locator('.xterm-screen').boundingBox();
  if (!screen) throw new Error('No dashboard screen');
  const {rows, sliding} = await host.evaluate((host) => {
    const term = globalThis.measuredPanes?.get(host);
    if (!term) throw new Error('Missing dashboard terminal');
    const buffer = term.buffer.active;
    // Each of the three keys starts a 300 ms slide on row 9 in the pinned registry.
    const line = buffer.getLine(buffer.viewportY + 9);
    if (!line) throw new Error('Missing dashboard line');
    return {rows: term.rows, sliding: /[▉▊▋▌▍▎▏]/u.test(line.translateToString())};
  });
  const height = screen.height / rows;
  // Exclude the right edge while the terminal is catching up with a splitter resize.
  return {area: {x: screen.x, y: screen.y + height * 9, width: screen.width * 0.8, height}, sliding};
}

const hash = (png: Buffer) => createHash('sha256').update(png).digest('hex');

/** Example: an unchanged crop or changed geometry is a missing observation, never a zero-latency response. */
export function observedChange(before: Banner, after: Banner, changed: boolean) {
  const stable = isDeepStrictEqual(before.area, after.area);
  return stable && changed && !before.sliding && after.sliding;
}

/** Example: step zero presses 1 and waits for the status banner to start sliding. */
export async function interact(surface: Surface, step: number, folder: string) {
  const {page} = surface;
  const key = String(1 + (step % 3));
  await page.locator('.term_wrapper').nth(3).click();
  const before = await banner(page);
  const [first] = await captureAreas(surface, [before.area]);
  const begin = performance.now();
  await page.keyboard.press(key);
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
  const input = performance.now() - begin;
  let after = await banner(page);
  while (!after.sliding && performance.now() - begin < 900) {
    await Bun.sleep(15);
    after = await banner(page);
  }
  const [last] = await captureAreas(surface, [after.area]);
  const elapsed = performance.now() - begin;
  const observed = observedChange(before, after, !first.equals(last));
  const prefix = path.join(folder, `input-${step}`);
  await Promise.all([writeFile(`${prefix}-before.png`, first), writeFile(`${prefix}-after.png`, last)]);
  return {
    input,
    key,
    before: {...before, hash: hash(first)},
    after: {...after, hash: hash(last)},
    presentationMs: observed ? elapsed : null
  };
}
