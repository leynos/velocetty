/** @file Measure repeated glyph pressure in the mounted terminal and after pool eviction. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {glyphPage, verifyReturn} from './glyphs';
import {runProbe} from './launch';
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
  const state = await page.evaluate(() => {
    const buffer = globalThis.__baudProbe.term.buffer.active;
    const {cols, rows} = globalThis.__baudProbe.term;
    if (cols < 60 || rows < 18) throw new Error('Insufficient grid');
    const widths = Array.from({length: 60}, (_, i) => buffer.getLine(1)?.getCell(i)?.getWidth());
    return {cols, rows, cursor: [buffer.cursorX, buffer.cursorY], widths, events: globalThis.atlasEvents};
  });
  const image = await page.locator('.term_active .xterm-screen').first().screenshot({path: file});
  return {...state, hash: createHash('sha256').update(image).digest('hex')};
}

await runProbe(async ({page, app, destination, actual}) => {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100, 800));
  const show = await hide(page, app, 'hidden');
  await show();
  await page.waitForTimeout(1000);
  const unicode = await prepare(page);
  const cycles = process.argv.includes('--stress') ? 10 : 2;
  await paint(page, '\x1B[?25l\x1B[2J\x1B[HKEEP ▀ 界 é 🌐' + glyphPage(0));
  const initial = await snapshot(page, path.join(destination, 'initial.png'));
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    for (let index = 1; index <= 32; index += 1) await paint(page, glyphPage(index));
    await page.evaluate(() => globalThis.__baudProbe.term.clearTextureAtlas());
    if (cycle === cycles - 1) {
      const restore = await hide(page, app, 'over-pool');
      await restore();
      await page.waitForTimeout(1000);
    }
    await paint(page, glyphPage(0));
    const current = await snapshot(page, path.join(destination, cycle + '.png'));
    const memory = await app.evaluate(({app}) =>
      app.getAppMetrics().map(({type, memory}) => [type, memory.workingSetSize])
    );
    await writeFile(
      path.join(destination, cycle + '.json'),
      JSON.stringify({unicode, actual, initial, current, memory})
    );
    verifyReturn(initial.hash, current.hash, current.cursor);
    if (initial.widths.join(',') !== current.widths.join(',')) throw new Error('Changed cell widths');
  }
});
