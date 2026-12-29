/**
 * @file Drive window geometry, painting and pane changes for atlas.ts.
 * The commands use surfaces.ts for window operations and leave all screenshot and
 * memory queries to atlas-queries.ts.
 */
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {inactiveRenderer} from './atlas-queries';
import {detectRenderer} from './filmstrip-queries';
import type {Probe} from './launch';
import {waitForFit} from './pty-fit';
import {defaultPtyTimeouts} from './pty-options';
import {hide} from './surfaces';

type WindowProbe = Pick<Probe, 'page' | 'app' | 'actual'>;

/** Example: paint(page, glyphPage(0)) allows two animation frames for the return. */
export async function paint(page: Pick<Page, 'evaluate'>, data: string) {
  await page.evaluate(async (text) => {
    const {term} = globalThis.__baudProbe;
    await new Promise<void>((done) => term.write(text, done));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }, data);
}

/** Example: establish(probe) warms up the fallback tab bar before measuring it. */
export async function establish({page, app, actual}: WindowProbe, warmTab = actual !== 'webgl') {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100, 1050));
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  if (warmTab) {
    const show = await hide(page, app, 'hidden');
    await show();
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  }
}

/** Example: sample the original pane immediately after the split takes the one available slot. */
export async function awaitFallback(page: Page) {
  const webgl = async () => (await inactiveRenderer(page)) === 'webgl';
  await waitForCondition(webgl, 20_000, 'Original did not reacquire the slot');
  await waitForCondition(async () => !(await webgl()), 20_000, 'Original did not yield the slot');
}

/** Example: obscure(probe) returns the command to restore the pane before a fresh paint. */
export async function obscure({page, app, actual}: WindowProbe) {
  const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
  return async () => {
    await restore();
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
    if (actual === 'webgl') {
      await waitForCondition(
        async () => (await detectRenderer(page)) === actual,
        20_000,
        'Original renderer did not recover'
      );
    }
  };
}

/** Example: matchGrid(page, {cols:104,rows:23}) sizes only the independent control. */
export async function matchGrid(page: Pick<Page, 'evaluate'>, {cols, rows}: Readonly<{cols: number; rows: number}>) {
  await page.evaluate(({cols, rows}) => globalThis.__baudProbe.term.resize(cols, rows), {cols, rows});
}
