/** @file Measure repeated glyph pressure in the mounted terminal and after pool eviction. */
import {digest} from './digest';
import {liveContexts} from './contexts';
import {waitForFit} from './pty-fit';
import {defaultPtyTimeouts} from './pty-options';
import {mountMeasureAndRemoveFontSample} from './browser-fonts';
import {readFontOptions} from './probe';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {expectedGlyphs, glyphPage, glyphCycle, stationary, verifyGlyphs, verifyReturn} from './glyphs';
import {parseProbeArguments, runProbe, filmstripLaunch, type Probe} from './launch';
import {detectRenderer} from './filmstrip-queries';
import {hide} from './surfaces';

type Atlas = {onChangeTextureAtlas?: (fn: () => void) => void; onAddTextureAtlasCanvas?: (fn: () => void) => void};
declare global {
  var atlasEvents: {changed: number; added: number; observable: boolean};
}
async function prepare(page: Page) {
  return page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    // SAFETY: Only inspect optional public atlas events on the fixture's mounted add-ons.
    const view = term as typeof term & {_addonManager: {_addons: {instance: Atlas}[]}};
    const addon = view._addonManager._addons.find(({instance}) => instance.onChangeTextureAtlas)?.instance;
    const events = {changed: 0, added: 0, observable: Boolean(addon)};
    globalThis.atlasEvents = events;
    addon?.onChangeTextureAtlas?.(() => {
      events.changed += 1;
    });
    addon?.onAddTextureAtlasCanvas?.(() => {
      events.added += 1;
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

async function snapshot(page: Page, file: string) {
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
  const image = await page.locator('.term_active .xterm-screen').first().screenshot({path: file});
  return {...state, actual: await detectRenderer(page), contexts: await liveContexts(page), hash: digest(image)};
}

async function establish({page, app, actual}: Probe) {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100, 800));
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  if (actual !== 'webgl') {
    const show = await hide(page, app, 'hidden');
    await show();
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  }
  const unicode = await prepare(page);
  const options = await readFontOptions(page);
  const fonts = await mountMeasureAndRemoveFontSample(page, stationary);
  return {unicode, options, fonts};
}

async function turnover({page, app, actual}: Probe) {
  const restore = await hide(page, app, actual === 'webgl' ? 'over-pool' : 'hidden');
  const pressure = {contexts: await liveContexts(page), active: await detectRenderer(page)};
  await restore();
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  return pressure;
}

function verifyState(state: Awaited<ReturnType<typeof snapshot>>, actual: string) {
  if (state.actual !== actual) throw new Error('Renderer changed during trial');
  if (state.contexts !== Number(actual === 'webgl')) throw new Error('Wrong context count');
  if (state.cols < 60 || state.rows < 18) throw new Error('Insufficient grid');
  verifyGlyphs(state);
}

function verifyEnvironment({unicode, options}: Awaited<ReturnType<typeof establish>>) {
  if (unicode !== '11') throw new Error('Unexpected Unicode width policy');
  if (options.fontFamily !== 'DejaVu Sans Mono' || options.fontSize !== 14) throw new Error('Unexpected font request');
}

async function rejectStale({page, destination}: Probe, expected: string) {
  const stale = await snapshot(page, path.join(destination, 'stale.png'));
  await writeFile(path.join(destination, 'stale.json'), JSON.stringify(stale));
  verifyGlyphs(stale);
  if (stale.hash === expected) throw new Error('Pressure page failed to change the reference picture');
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
    await save('initial.json', {actual, ...environment, cycles, sha256: digest(trace), expectedGlyphs, initial});
    verifyState(initial, actual);
    verifyEnvironment(environment);
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (const data of pressure) await paint(page, data);
      if (cycle === 0) await rejectStale(probe, initial.hash);
      await page.evaluate(() => globalThis.__baudProbe.term.clearTextureAtlas());
      const pool = cycle === cycles - 1 ? await turnover(probe) : null;
      await paint(page, glyphPage(0));
      const current = await snapshot(page, path.join(destination, `${cycle}.png`));
      const memory = await app.evaluate(({app}) =>
        app.getAppMetrics().map(({type, memory}) => [type, memory.workingSetSize])
      );
      await save(`${cycle}.json`, {actual, initial, current, pool, memory});
      verifyState(current, actual);
      verifyReturn(initial.hash, current.hash);
    }
  },
  filmstripLaunch
);
