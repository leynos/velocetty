/**
 * @file Replay deterministic byte blocks through the disposable Bash PTY shared by Electron probes.
 * run.ts and recovery.ts use the same handshake with writer.ts to isolate timed
 * input from shell startup and echo.
 */
import {copyFile, readFile, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {files, parseEmissions, assertPacing, type Request} from './protocol';
import {installProbe, parsedThrough} from './probe';
import manifest from './fixtures/synthetic-v1/manifest.json';
import {cuts, previousDeadline} from './schedule';

/** Example: prepare(page, profile.tempHome) starts the reader in the default 12 by 4 fixture. */
export async function prepare(page: Page, home: string, size?: {columns: number; rows: number} | null) {
  await waitForRendererReady(page, 45_000);
  await page.locator('.xterm').first().click();
  await copyFile(new URL('writer.ts', import.meta.url), path.join(home, 'writer.ts'));
  await copyFile(new URL('protocol.ts', import.meta.url), path.join(home, 'protocol.ts'));
  await copyFile(new URL('schedule.ts', import.meta.url), path.join(home, 'schedule.ts'));
  await symlink(process.execPath, path.join(home, 'bun'));
  await page.keyboard.insertText(
    `stty -echo -opost; while true; do if test -f "$HOME/${files.go}"; then if test -f "$HOME/${files.requests}"; then "$HOME/bun" "$HOME/writer.ts"; else cat "$HOME/${files.block}"; fi; rm "$HOME/${files.go}"; fi; sleep 0.02; done`
  );
  await page.keyboard.press('Enter');
  await writeFile(path.join(home, files.block), 'BAUD-PROBE');
  await writeFile(path.join(home, files.go), '');
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, files.go)).exists()),
    10_000,
    'PTY handshake timed out'
  );
  await waitForFit(page);
  await installProbe(page, size);
}

/** Example: deliver(page, home, block, block.length) awaits the first parser acknowledgement. */
export async function deliver(page: Page, home: string, bytes: Buffer, offset: number | null) {
  await writeFile(path.join(home, files.block), bytes);
  await writeFile(path.join(home, files.go), '');
  if (offset !== null) await waitForParser(page, offset);
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, files.go)).exists()),
    10_000,
    'PTY acknowledgement missing'
  );
}

/** Example: waitForParser(page, 147) waits for all trace callbacks after restoring a hidden pane. */
export async function waitForParser(page: Page, offset: number) {
  await waitForCondition(() => parsedThrough(page, offset), 10_000, 'Parser checkpoint timed out');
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
  const previousAtMs = previousDeadline(manifest.chunks, start);
  const reply = await sendRequests({
    page,
    home,
    trace,
    requested,
    previousAtMs,
    offset: range.barrier === 'writer' ? null : end
  });
  const emitted = parseEmissions(reply, requested);
  assertPacing(emitted, previousAtMs);
  return {
    requested,
    emitted,
    shellLocale: JSON.parse(await readFile(path.join(home, 'locale'), 'utf8'))
  };
}

async function sendRequests({
  page,
  home,
  trace,
  requested,
  previousAtMs,
  offset
}: {
  page: Page;
  home: string;
  trace: Buffer;
  requested: Request[];
  previousAtMs: number;
  offset: number | null;
}) {
  await writeFile(path.join(home, files.requests), JSON.stringify({chunks: requested, previousAtMs}));
  await deliver(page, home, trace, offset);
  return readFile(path.join(home, files.emissions), 'utf8');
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
