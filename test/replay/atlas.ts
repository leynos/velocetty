/** @file Measure repeated glyph pressure in the mounted terminal and after pool eviction. */
import assert from 'node:assert/strict';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {digest} from './digest';
import {liveContexts} from './contexts';
import {waitForFit} from './pty-fit';
import {defaultPtyTimeouts} from './pty-options';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {readFontOptions} from './probe';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {
  verifyNaturalTurnover,
  atlasSweep,
  verifyFontSample,
  expectedGlyphs,
  glyphPage,
  glyphCycle,
  fontSample,
  verifyGlyphs,
  verifyReturn
} from './glyphs';
import {parseProbeArguments, runProbe, filmstripLaunch, type Probe} from './launch';
import {detectRenderer} from './filmstrip-queries';
import {hide} from './surfaces';

type Atlas = {
  onRemoveTextureAtlasCanvas?: (fn: () => void) => void;
  onChangeTextureAtlas?: (fn: () => void) => void;
  onAddTextureAtlasCanvas?: (fn: () => void) => void;
};
declare global {
  var atlasEvents: {changed: number; added: number; removed: number; tracksRemoval: boolean; observable: boolean};
}
async function prepare(page: Page) {
  return page.evaluate(() => {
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
    globalThis.atlasEvents = events;
    addon.onChangeTextureAtlas?.(() => {
      events.changed += 1;
    });
    addon.onAddTextureAtlasCanvas?.(() => {
      events.added += 1;
    });
    addon.onRemoveTextureAtlasCanvas?.(() => {
      events.removed += 1;
    });
    return term.unicode.activeVersion;
  });
}

async function paint(page: Page, data: string) {
  await page.evaluate(async (text) => {
    const {term} = globalThis.__baudProbe;
    await new Promise<void>((done) => term.write(text, done));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }, data);
}

async function snapshot(page: Page, file: string, inactive = false) {
  const state = await page.evaluate(
    (lengths) => {
      const {term} = globalThis.__baudProbe;
      const buffer = term.buffer.active;
      const lines = lengths.map((_, y) => buffer.getLine(y)?.translateToString(true) ?? '');
      const widths = lengths.map((length, y) =>
        Array.from({length}, (_, x) => buffer.getLine(y)?.getCell(x)?.getWidth() ?? -1)
      );
      return {
        cols: term.cols,
        rows: term.rows,
        lines,
        widths,
        cursor: [buffer.cursorX, buffer.cursorY],
        events: globalThis.atlasEvents,
        scale: devicePixelRatio
      };
    },
    expectedGlyphs.widths.map((row) => row.length)
  );
  const pane = page.locator(inactive ? '.term_fit:not(.term_active) > .term_wrapper' : '.term_active .term_wrapper');
  const image = await pane.locator('.xterm-screen').screenshot({path: file});
  const actual = inactive ? await inactiveRenderer(page) : await detectRenderer(page);
  return {...state, actual, contexts: await liveContexts(page), hash: digest(image)};
}

async function establish({page, app, actual}: Probe) {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100, 1050));
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  if (actual !== 'webgl') {
    const show = await hide(page, app, 'hidden');
    await show();
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  }
  const unicode = await prepare(page);
  const options = await readFontOptions(page);
  const fonts = await mountMeasureAndRemoveFontSample(page, fontSample);
  return {unicode, options, fonts};
}

async function inactiveRenderer(page: Page) {
  if (await liveContexts(page, 'inactive')) return 'webgl';
  const rows = await page.locator('.term_fit:not(.term_active) > .term_wrapper .xterm-rows').count();
  return rows > 0 ? 'dom' : 'canvas';
}

async function captureFallback(page: Page, file: string) {
  // In a saturated single-slot pool the two visible panes keep retrying.
  // Sample the original pane immediately after it yields the slot.
  const webgl = async () => (await inactiveRenderer(page)) === 'webgl';
  await waitForCondition(webgl, 20_000, 'Original did not reacquire the slot');
  await waitForCondition(async () => !(await webgl()), 20_000, 'Original did not yield the slot');
  const result = await snapshot(page, file, true);
  verifyGlyphs(result);
  assert.notEqual(result.actual, 'webgl');
  assert.equal(result.contexts, 1);
  return result;
}

async function checkFallback({page, destination}: Probe) {
  const initial = await captureFallback(page, path.join(destination, 'fallback.png'));
  await writeFile(path.join(destination, 'fallback.json'), JSON.stringify(initial));
  await paint(page, glyphPage(1));
  await paint(page, glyphPage(0));
  const returned = await captureFallback(page, path.join(destination, 'fallback-return.png'));
  assert.equal(initial.actual, returned.actual);
  verifyReturn(initial.hash, returned.hash);
  return {initial, returned};
}

async function turnover(probe: Probe) {
  const {page, app, actual, destination} = probe;
  const before = await snapshot(page, path.join(destination, 'before-hide.png'));
  const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
  const fallback = actual === 'webgl' ? await checkFallback(probe) : null;
  await restore();
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  if (actual === 'webgl')
    await waitForCondition(
      async () => (await detectRenderer(page)) === actual,
      20_000,
      'Original renderer did not recover'
    );
  const restored = await snapshot(page, path.join(destination, 'before-repaint.png'));
  verifyState(restored, actual);
  verifyReturn(before.hash, restored.hash);
  return {before, fallback, restored};
}

function verifyState(state: Awaited<ReturnType<typeof snapshot>>, actual: string) {
  if (state.actual !== actual) throw new Error('Renderer changed during trial');
  if (state.contexts !== Number(actual === 'webgl')) throw new Error('Wrong context count');
  if (state.cols < 60 || state.rows < 18) throw new Error('Insufficient grid');
  verifyGlyphs(state);
}

function verifyEnvironment({unicode, options, fonts}: Awaited<ReturnType<typeof establish>>) {
  verifyFontSample(fonts);
  if (unicode !== '11') throw new Error('Unexpected Unicode width policy');
  if (options.fontFamily !== 'DejaVu Sans Mono' || options.fontSize !== 14) throw new Error('Unexpected font request');
}

async function rejectStale({page, destination}: Probe, expected: string) {
  const stale = await snapshot(page, path.join(destination, 'stale.png'));
  await writeFile(path.join(destination, 'stale.json'), JSON.stringify(stale));
  verifyGlyphs(stale);
  assert.throws(() => verifyReturn(expected, stale.hash), /Returning page differs/);
}

await runProbe(
  parseProbeArguments(process.argv.slice(2)),
  async (probe) => {
    const {page, app, destination, actual} = probe;
    const environment = await establish(probe);
    const cycles = Math.max(2, probe.rounds);
    const {start, pressure, trace} = glyphCycle();
    const save = <T>(file: string, data: T) => writeFile(path.join(destination, file), JSON.stringify(data));
    await writeFile(path.join(destination, 'cycle.ansi'), trace);
    await paint(page, start);
    const initial = await snapshot(page, path.join(destination, 'initial.png'));
    await save('initial.json', {
      build: probe.build,
      actual,
      ...environment,
      cycles,
      sha256: digest(trace),
      expectedGlyphs,
      initial
    });
    verifyState(initial, actual);
    verifyEnvironment(environment);
    if (actual === 'webgl') {
      const sweep = atlasSweep();
      await writeFile(path.join(destination, 'pressure.ansi'), sweep.join(''));
      for (const data of sweep) await paint(page, data);
    }
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (const data of pressure) await paint(page, data);
      if (cycle === 0) await rejectStale(probe, initial.hash);
      const forced = cycle % 2 === 1;
      if (forced) await page.evaluate(() => globalThis.__baudProbe.term.clearTextureAtlas());

      await paint(page, glyphPage(0));
      const current = await snapshot(page, path.join(destination, `${cycle}.png`));
      const memory = await app.evaluate(({app}) =>
        app.getAppMetrics().map(({type, memory}) => [type, memory.workingSetSize])
      );
      await save(`${cycle}.json`, {actual, initial, current, memory, forced});
      verifyState(current, actual);
      if (cycle === 0 && actual === 'webgl') verifyNaturalTurnover(current.events);
      verifyReturn(initial.hash, current.hash);
    }
    await save('turnover.json', await turnover(probe));
  },
  filmstripLaunch
);
