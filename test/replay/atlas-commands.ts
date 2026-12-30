/**
 * @file Drive window geometry, painting and pane changes for atlas.ts.
 * The commands use surfaces.ts for window operations and leave all screenshot and
 * memory queries to atlas-queries.ts.
 */
import type {Page} from 'playwright';
import {waitForCondition} from '../testUtils/wait-for-condition';
import {detectRenderer} from './filmstrip-queries';
import {inactiveRenderer, inactiveRendererPorts} from './atlas-queries';
import type {Probe} from './launch';
import {waitForFit} from './pty-fit';
import {defaultPtyTimeouts} from './pty-options';
import {hide} from './surfaces';
import {glyphPage} from './glyphs';

type WindowProbe = Pick<Probe, 'page' | 'app' | 'actual'>;
export type RestoreSplit = () => Promise<void>;
/** Injected bounded polling used by atlas replay commands, separate from their observations. */
export type WaitForAtlasCondition = typeof waitForCondition;

/** Example: paint(page, glyphPage(0)) allows two animation frames for the return. */
export async function paint(page: Pick<Page, 'evaluate'>, data: string) {
  await page.evaluate(async (text) => {
    const {term} = globalThis.__baudProbe;
    await new Promise<void>((done) => term.write(text, done));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }, data);
}

/** Example: clearAtlas(page) forces the next paint to rebuild the xterm atlas. */
export async function clearAtlas(page: Pick<Page, 'evaluate'>) {
  await page.evaluate(() => globalThis.__baudProbe.term.clearTextureAtlas());
}

/** Example: prepareWindowForMeasurement(probe) resizes the window and warms the tab bar. */
export async function prepareWindowForMeasurement({page, app, actual}: WindowProbe, warmTab = actual !== 'webgl') {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100, 1050));
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  if (warmTab) {
    const show = await hide(page, app, 'hidden');
    await show();
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  }
}

/**
 * Example: obscure(probe, wait) returns the command to restore the pane before a fresh paint.
 * The injected waiter is the test-only wall-clock polling adapter used by atlas replay commands.
 */
export async function obscure(
  {page, app, actual}: WindowProbe,
  wait: WaitForAtlasCondition = waitForCondition
): Promise<RestoreSplit> {
  const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
  return async () => {
    await restore();
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
    if (actual === 'webgl') {
      await wait(async () => (await detectRenderer(page)) === actual, 20_000, 'Original renderer did not recover');
    }
  };
}

/** Example: waitForRendererFallback(page, wait) resolves after the inactive pane yields WebGL. */
export async function waitForRendererFallback(page: Page, wait: WaitForAtlasCondition = waitForCondition) {
  await wait(
    async () => (await inactiveRenderer(inactiveRendererPorts(page))) !== 'webgl',
    20_000,
    'Original did not enter fallback while capacity was occupied'
  );
}

export type FallbackTurnoverPorts = Readonly<{
  paint: typeof paint;
  obscure: typeof obscure;
  waitForRendererFallback: typeof waitForRendererFallback;
  waitForCondition: WaitForAtlasCondition;
}>;

/** Example: driveFallbackTurnover(probe, restore) paints, restores, and reopens the split. */
export async function driveFallbackTurnover(
  probe: WindowProbe,
  restore: RestoreSplit,
  ports?: FallbackTurnoverPorts
): Promise<RestoreSplit> {
  const commands = ports ?? {paint, obscure, waitForRendererFallback, waitForCondition};
  await commands.paint(probe.page, glyphPage(1));
  await commands.paint(probe.page, glyphPage(0));
  await restore();
  const restoreAgain = await commands.obscure(probe, commands.waitForCondition);
  await commands.waitForRendererFallback(probe.page, commands.waitForCondition);
  return restoreAgain;
}

/** Example: matchGrid(page, {cols:104,rows:23}) sizes only the independent control. */
export async function matchGrid(page: Pick<Page, 'evaluate'>, {cols, rows}: Readonly<{cols: number; rows: number}>) {
  await page.evaluate(({cols, rows}) => globalThis.__baudProbe.term.resize(cols, rows), {cols, rows});
}
