/**
 * @file Drive window geometry, painting, atlas listeners and pane changes for atlas.ts.
 * The commands use surfaces.ts for window operations and leave all screenshot and
 * memory queries to atlas-queries.ts. The event handle belongs to one trial.
 */
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {inactiveRenderer} from './atlas-queries';
import {detectRenderer} from './filmstrip-queries';
import type {Probe} from './launch';
import {waitForFit} from './pty-fit';
import {defaultPtyTimeouts} from './pty-options';
import {hide} from './surfaces';

type Subscribe = (fn: () => void) => {dispose: () => void};
type Atlas = {
  onRemoveTextureAtlasCanvas?: Subscribe;
  onChangeTextureAtlas?: Subscribe;
  onAddTextureAtlasCanvas?: Subscribe;
};

/** Example: observeAtlasEvents(page) attaches counters until the trial disposes the handle. */
export function observeAtlasEvents(page: Page) {
  return page.evaluateHandle(() => {
    const {term} = globalThis.__baudProbe;
    // SAFETY: Only inspect optional public atlas events on the fixture's mounted add-ons.
    const view = term as typeof term & {_addonManager: {_addons: {instance: Atlas}[]}};
    const addon: Atlas =
      view._addonManager._addons.map(({instance}) => instance).find((item) => item.onChangeTextureAtlas) ?? {};
    const events = {
      changed: 0,
      added: 0,
      removed: 0,
      tracksRemoval: Boolean(addon.onRemoveTextureAtlasCanvas),
      observable: Boolean(addon.onChangeTextureAtlas)
    };
    const subscriptions = [
      addon.onChangeTextureAtlas?.(() => {
        events.changed += 1;
      }),
      addon.onAddTextureAtlasCanvas?.(() => {
        events.added += 1;
      }),
      addon.onRemoveTextureAtlasCanvas?.(() => {
        events.removed += 1;
      })
    ];
    return {events, subscriptions};
  });
}

export type AtlasObservation = Awaited<ReturnType<typeof observeAtlasEvents>>;

/** Example: stopObserving(handle) releases listeners and the browser-side object. */
export async function stopObserving(handle: AtlasObservation) {
  try {
    await handle.evaluate(({subscriptions}) => {
      for (const subscription of subscriptions) subscription?.dispose();
    });
  } finally {
    await handle.dispose();
  }
}

/** Example: paint(page, glyphPage(0)) allows two animation frames for the return. */
export async function paint(page: Page, data: string) {
  await page.evaluate(async (text) => {
    const {term} = globalThis.__baudProbe;
    await new Promise<void>((done) => term.write(text, done));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }, data);
}

/** Example: establish(probe) warms up the fallback tab bar before measuring it. */
export async function establish({page, app, actual}: Probe, warmTab = actual !== 'webgl') {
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
export async function obscure({page, app, actual}: Probe) {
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
export async function matchGrid(page: Page, {cols, rows}: Readonly<{cols: number; rows: number}>) {
  await page.evaluate(({cols, rows}) => globalThis.__baudProbe.term.resize(cols, rows), {cols, rows});
}
