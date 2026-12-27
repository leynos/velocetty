/** @file Run under Xvfb after building the fixture. Both hosts must produce identical reports. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {_electron, chromium} from 'playwright';
import type {Page} from 'playwright';
import type {Terminal} from '@xterm/xterm';

declare global {
  var fixtureTerminals: Map<string, Terminal>;
}
async function checkSplit(page: Page, originalColumns: number) {
  await page.getByRole('button', {name: 'Split'}).click();
  await page.waitForFunction(
    (cols) => [...globalThis.fixtureTerminals.values()].every((term) => term.cols < cols),
    originalColumns
  );
  assert.equal(await page.locator('.xterm:visible').count(), 2);
  await page.getByRole('button', {name: 'B'}).click();
  await page.waitForFunction((cols) => globalThis.fixtureTerminals.get('A')?.cols === cols, originalColumns);
}

async function exercise(page: Page) {
  page.on('pageerror', (error) => console.error(error));
  await page.locator('.xterm').first().waitFor();
  await page.waitForFunction(() => globalThis.fixtureTerminals.get('B')?.buffer.active.cursorX === 4);
  const initial = await page.evaluate(() => {
    const term = globalThis.fixtureTerminals.get('A');
    if (!term) throw new Error('No first terminal');
    term.select(0, 79, 4);
    return {
      selection: term.getSelection(),
      cols: term.cols,
      rows: term.rows,
      scrollback: term.buffer.active.baseY,
      cursor: term.buffer.active.cursorY
    };
  });
  assert.deepEqual(
    await page
      .locator('[data-renderer]')
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-renderer'))),
    ['DOM', 'DOM']
  );
  assert.equal(initial.selection, 'A-79');
  assert.equal(initial.scrollback, 80 - initial.rows);
  assert.equal(initial.cursor, initial.rows - 1);
  await page.getByRole('button', {name: 'B'}).click();
  await page.locator('.xterm:visible').click();
  await page.keyboard.type('xyz');
  await page.waitForFunction(() => globalThis.fixtureTerminals.get('B')?.buffer.active.cursorX === 7);
  await checkSplit(page, initial.cols);
  await page.evaluate(() => {
    const section = document.querySelector('section');
    if (section) section.style.width = '420px';
  });
  await page.waitForFunction((cols) => globalThis.fixtureTerminals.get('A')?.cols !== cols, initial.cols);
  await page.getByRole('button', {name: 'A'}).click();
  const lines = await page.evaluate(() =>
    Array.from(globalThis.fixtureTerminals.values(), (term) => term.buffer.active.getLine(79)?.translateToString(true))
  );
  assert.deepEqual(lines, ['A-79', 'B-79xyz']);
  return {initial, lines};
}
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_BIN, args: ['--no-sandbox']});
async function browserRun() {
  try {
    const page = await browser.newPage({viewport: {width: 800, height: 600}});
    await page.goto(pathToFileURL(path.resolve('target/browser-terminal-v1/index.html')).href);
    return await exercise(page);
  } finally {
    await browser.close();
  }
}
const expected = await browserRun();
const app = await _electron.launch({
  executablePath: path.resolve('node_modules/electron/dist/electron'),
  args: [
    '--no-sandbox',
    '--disable-gpu',
    '--force-device-scale-factor=1',
    '--user-data-dir=' + path.resolve('target/fixture-profile'),
    'test/browser-terminal/electron.mjs'
  ]
});
try {
  const observed = await exercise(await app.firstWindow());
  console.log({expected, observed});
  assert.deepEqual(observed.lines, expected.lines);
} finally {
  await app.close();
}
