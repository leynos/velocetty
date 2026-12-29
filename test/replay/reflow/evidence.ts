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

/** Example: evidenceFor(page,dir).image('original.png') captures only the synthetic terminal. */
export function evidenceFor(page: Page, destination: string): Evidence {
  return {
    trace: (bytes) => writeFile(path.join(destination, 'reflow.ansi'), bytes),
    image: async (name) => {
      const png = await page.locator(`${originalPane} .xterm-screen`).screenshot({timeout: 3000});
      await writeFile(path.join(destination, name), png);
    },
    report: (data) => writeFile(path.join(destination, 'report.json'), JSON.stringify(data))
  };
}
