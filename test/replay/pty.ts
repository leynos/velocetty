/** @file Replay deterministic byte blocks through the disposable Bash PTY shared by Electron probes. */
import {copyFile, readFile, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {installProbe} from './probe';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {cuts} from './schedule';

/** Example: prepare(page, profile.tempHome) starts the reader in the default 12 by 4 fixture. */
export async function prepare(page: Page, home: string, size?: {columns: number; rows: number} | null) {
  await waitForRendererReady(page, 45_000);
  await page.locator('.xterm').first().click();
  await copyFile(new URL('writer.ts', import.meta.url), path.join(home, 'writer.ts'));
  await symlink(process.execPath, path.join(home, 'bun'));
  await page.keyboard.insertText(
    'stty -echo -opost; while true; do if test -f "$HOME/go"; then if test -f "$HOME/requests"; then "$HOME/bun" "$HOME/writer.ts"; else cat "$HOME/block"; fi; rm "$HOME/go"; fi; sleep 0.02; done'
  );
  await page.keyboard.press('Enter');
  await writeFile(path.join(home, 'block'), 'BAUD-PROBE');
  await writeFile(path.join(home, 'go'), '');
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, 'go')).exists()),
    10_000,
    'PTY handshake timed out'
  );
  await waitForFit(page);
  await installProbe(page, size);
}

/** Example: deliver(page, home, block, block.length) awaits the first parser acknowledgement. */
export async function deliver(page: Page, home: string, bytes: Buffer, offset: number | null) {
  await writeFile(path.join(home, 'block'), bytes);
  await writeFile(path.join(home, 'go'), '');
  if (offset !== null) await waitForParser(page, offset);
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, 'go')).exists()),
    10_000,
    'PTY acknowledgement missing'
  );
}

/** Example: waitForParser(page, 147) waits for all trace callbacks after restoring a hidden pane. */
export async function waitForParser(page: Page, offset: number) {
  await waitForCondition(
    () =>
      page.evaluate((target) => {
        const {writes} = globalThis.__baudProbe;
        const text = writes
          .filter((sample) => sample.lag >= 0)
          .map((sample) => sample.data)
          .join('');
        return new TextEncoder().encode(text).length >= target;
      }, offset),
    10_000,
    'Parser checkpoint timed out'
  );
}

/** Example: deliverSchedule(page, home, trace, {start: 0, end: 21}) stops at the first manifest barrier. */
export async function deliverSchedule(
  page: Page,
  home: string,
  trace: Buffer,
  range: {start: number; end: number; barrier?: 'writer' | 'parser'}
) {
  const {start, end} = range;
  const requested = cuts(manifest.chunks, start, end);
  await writeFile(path.join(home, 'requests'), JSON.stringify(requested));
  await deliver(page, home, trace, range.barrier === 'writer' ? null : end);
  const emitted: {offset: number; length: number; atMs: number; sentMs: number}[] = JSON.parse(
    await readFile(path.join(home, 'emissions'), 'utf8')
  );
  return {requested, emitted};
}

/** Example: waitForFit(page) lets the mounted pane finish its 500 ms ResizeObserver debounce. */
export async function waitForFit(page: Page) {
  await page
    .locator('.term_wrapper')
    .first()
    .evaluate(async (wrapper) => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof globalThis.setTimeout>;
        const observer = new ResizeObserver(() => {
          globalThis.clearTimeout(timer);
          timer = globalThis.setTimeout(() => {
            observer.disconnect();
            requestAnimationFrame(() => resolve());
          }, 500);
        });
        observer.observe(wrapper);
      });
    });
}
