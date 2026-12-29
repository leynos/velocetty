/** @file Run under Xvfb after building the fixture. Compare text across hosts and report their individual layout metrics. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {_electron, chromium} from 'playwright';
import type {Page} from 'playwright';
// Both fixture versions expose this subset of the public terminal surface.
type Terminal = Pick<import('xterm').Terminal, 'getSelection' | 'select' | 'cols' | 'rows' | 'buffer'>;

declare global {
  var fixtureTerminals: Map<string, Terminal>;
}

async function assertRendererSelection(page: Page) {
  const renderers = await page
    .locator('section[aria-label] > [data-renderer]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-renderer')));
  const expectedRenderer = process.env.XTERM_SCOPED_ROOT ? 'DOM' : 'Canvas';
  assert.deepEqual(renderers, [expectedRenderer, expectedRenderer]);
  return renderers;
}

const readSelection = (page: Page) => page.evaluate(() => globalThis.fixtureTerminals.get('A')?.getSelection());

const capturePageErrors = (page: Page): Error[] => {
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  return errors;
};

async function exercise(page: Page, errors: readonly Error[]) {
  await page.locator('.xterm').first().waitFor();
  await page.waitForFunction(() => globalThis.fixtureTerminals.get('B')?.buffer.active.cursorX === 4);
  const renderers = await assertRendererSelection(page);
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
  assert.equal(initial.selection, 'A-79');
  assert.equal(initial.scrollback, 80 - initial.rows);
  assert.equal(initial.cursor, initial.rows - 1);
  await page.getByRole('button', {name: 'B'}).click();
  assert.equal(await readSelection(page), initial.selection, 'selection after switching away');
  await page.locator('.xterm:visible').click();
  await page.keyboard.type('xyz');
  await page.waitForFunction(() => globalThis.fixtureTerminals.get('B')?.buffer.active.cursorX === 7);
  await page.evaluate(() => {
    const section = document.querySelector('section');
    if (section) section.style.width = '420px';
  });
  await page.waitForFunction((cols) => globalThis.fixtureTerminals.get('A')?.cols !== cols, initial.cols);
  assert.equal(await readSelection(page), initial.selection, 'selection after fit');
  await page.getByRole('button', {name: 'A'}).click();
  assert.equal(await readSelection(page), initial.selection, 'selection after returning');
  const lines = await page.evaluate(() =>
    Array.from(globalThis.fixtureTerminals.values(), (term) => term.buffer.active.getLine(79)?.translateToString(true))
  );
  assert.deepEqual(lines, ['A-79', 'B-79xyz']);
  assert.deepEqual(errors, [], 'uncaught fixture page errors');
  return {initial, lines, renderers};
}
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_BIN, args: ['--no-sandbox']});
async function browserRun() {
  try {
    const page = await browser.newPage({viewport: {width: 800, height: 600}});
    const errors = capturePageErrors(page);
    await page.goto(pathToFileURL(path.resolve('target/browser-terminal-v1/index.html')).href);
    return await exercise(page, errors);
  } finally {
    await browser.close();
  }
}
const expected = await browserRun();
const app = await _electron.launch({
  executablePath: path.resolve('node_modules/electron/dist/electron'),
  args: [
    '--no-sandbox',
    '--force-device-scale-factor=1',
    '--user-data-dir=' + path.resolve('target/fixture-profile'),
    'test/browser-terminal/electron.mjs'
  ]
});
try {
  const page = await app.firstWindow();
  const errors = capturePageErrors(page);
  await page.goto(pathToFileURL(path.resolve('target/browser-terminal-v1/index.html')).href);
  const observed = await exercise(page, errors);
  console.log({expected, observed});
  assert.deepEqual(observed.lines, expected.lines);
} finally {
  await app.close();
}
