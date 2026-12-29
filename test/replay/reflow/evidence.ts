/**
 * @file Persist the reflow input, screen-only PNGs and checkpoint reports.
 * The replay and its no-sentinel control receive the same replaceable writer.
 */
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {originalPane} from './browser';

export type Status =
  | 'running'
  | 'pass'
  | 'mismatch'
  | 'splitter-failed'
  | 'pty-failed'
  | 'known-baseline-gap'
  | 'changed-baseline';
export type Evidence = Readonly<{
  trace: (bytes: Uint8Array) => Promise<void>;
  image: (name: string) => Promise<void>;
  report: <T extends {status: Status}>(data: T) => Promise<void>;
}>;

type Bounds = Readonly<{x: number; y: number; width: number; height: number}>;

/** Example: a 160 by 105 CSS pixel terminal occupies 192 by 126 pixels at 1.2 zoom. */
export function screenClip({x, y, width, height}: Bounds, zoom: number) {
  const left = Math.round(x * zoom);
  const top = Math.round(y * zoom);
  return {
    x: left,
    y: top,
    width: Math.round((x + width) * zoom) - left,
    height: Math.round((y + height) * zoom) - top
  };
}

/** Example: evidenceFor(page,dir).image('original.png') captures only the synthetic terminal. */
export function evidenceFor(page: Page, destination: string): Evidence {
  return {
    trace: (bytes) => writeFile(path.join(destination, 'reflow.ansi'), bytes),
    image: async (name) => {
      // Electron captures at page zoom. A CSS-only locator crop loses the final rows.
      const bounds = await page.locator(`${originalPane} .xterm-screen`).boundingBox({timeout: 3000});
      if (!bounds) throw new Error('Missing reflow screen');
      const zoom = await page.evaluate(() => devicePixelRatio);
      const png = await page.screenshot({clip: screenClip(bounds, zoom), timeout: 3000});
      await writeFile(path.join(destination, name), png);
    },
    report: (data) => writeFile(path.join(destination, 'report.json'), JSON.stringify(data))
  };
}
