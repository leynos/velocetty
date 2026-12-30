/**
 * @file Exercise the mounted Term resize observer with a real xterm selection.
 * The Linux deep suite runs these cases against the packaged application.
 */
import {_electron, type ElectronApplication, type JSHandle, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import type {Terminal} from 'xterm';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {installTerminalObserver} from '../testUtils/terminal-observer';
import {waitForFit} from '../replay/pty-fit';
import {defaultPtyTimeouts} from '../replay/pty-options';

async function fitWindow(app: ElectronApplication, page: Page, height: number) {
  const window = await app.browserWindow(page);
  try {
    await window.evaluate((target, pixels) => target.setContentSize(900, pixels), height);
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
  } finally {
    await window.dispose();
  }
}

type Scenario = 'linear' | 'rectangle' | 'wrapped' | 'hard break';

async function selectBeforeFit(term: Terminal, scenario: Scenario) {
  term.reset();
  const content = scenario === 'wrapped' ? 'A'.repeat(term.cols) + 'B' : 'ABC\r\nDEFGH';
  await new Promise<void>((resolve) => term.write(content, resolve));
  // ABC and DEF can also be copied by selecting a three-column rectangle.
  if (scenario === 'linear') term.select(0, 0, 3);
  if (scenario === 'rectangle') term.select(0, 0, term.cols + 3);
  const initial = term.rows;
  const listener = term.onResize(({rows}) => {
    if (rows === initial) return;
    listener.dispose();
    // Exercise the 6.0 clearing behaviour even on a 5.3 package. Only
    // the production fit wrapper can restore the selection afterwards.
    if (term.hasSelection()) term.clearSelection();
  });
  return {cols: term.cols, rows: initial};
}

// xterm.select() canonicalizes this endpoint to the previous row. Only a real
// mouse drag exercises column zero on the wrapped row.
async function dragToWrap(page: Page, {cols, rows}: {cols: number; rows: number}) {
  const screen = await page.locator('.xterm-screen').boundingBox();
  if (!screen) throw new Error('Missing xterm screen');
  const cell = screen.width / cols;
  const height = screen.height / rows;
  await page.mouse.move(screen.x + 1.2 * cell, screen.y + 0.5 * height);
  await page.mouse.down();
  await page.mouse.move(screen.x + 0.1 * cell, screen.y + 1.5 * height, {steps: 5});
  await page.mouse.up();
}

async function checkHardBreak(app: ElectronApplication, page: Page, terminal: JSHandle<Terminal>, rows: number) {
  const {left, top, height} = await terminal.evaluate((term) => {
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) throw new Error('Missing xterm screen');
    const rect = screen.getBoundingClientRect();
    return {left: rect.left + 1, top: rect.top, height: rect.height / term.rows};
  });
  await page.mouse.move(left, top + height / 2);
  await page.mouse.down();
  await page.mouse.move(left, top + 1.5 * height, {steps: 4});
  await page.mouse.up();
  const mouse = await terminal.evaluate((term) => ({text: term.getSelection(), range: term.getSelectionPosition()}));
  expect(mouse.range).toEqual({start: {x: 0, y: 0}, end: {x: 0, y: 1}});
  expect(mouse.text).toBe('ABC\n');
  await fitWindow(app, page, 560);
  const after = await terminal.evaluate((term) => ({
    rows: term.rows,
    text: term.getSelection(),
    range: term.getSelectionPosition()
  }));
  expect(after.rows).toBeGreaterThan(rows);
  expect(after.text).toBe('');
  expect(after.range).toBeUndefined();
  // A public length-based selection ends on the preceding row, omitting the hard break.
  const api = await terminal.evaluate((term) => {
    term.select(0, 0, term.cols);
    return {text: term.getSelection(), range: term.getSelectionPosition(), cols: term.cols};
  });
  expect(api.range).toEqual({start: {x: 0, y: 0}, end: {x: api.cols, y: 0}});
  expect(api.text).toBe('ABC');
}

async function checkSelection(app: ElectronApplication, scenario: Scenario) {
  const page = await app.firstWindow();
  await waitForRendererReady(page, 15_000);
  await fitWindow(app, page, 450);
  await installTerminalObserver(page);
  const terminal = await page.evaluateHandle(() => {
    const capture = globalThis.__velocettyRestoreCapture;
    if (!capture) throw new Error('No mounted pane');
    // SAFETY: the shared observer reads the real xterm instance from Term.
    return capture.terminal as Terminal;
  });
  try {
    const grid = await terminal.evaluate(selectBeforeFit, scenario);
    if (scenario === 'hard break') return await checkHardBreak(app, page, terminal, grid.rows);
    const wrapped = scenario === 'wrapped';
    if (wrapped) await dragToWrap(page, grid);
    const read = () =>
      terminal.evaluate((term) => ({
        buffer: term.buffer.active.type,
        rows: term.rows,
        text: term.getSelection(),
        range: term.getSelectionPosition()
      }));
    const before = await read();
    expect(before.buffer).toBe('normal');
    const expected = {linear: 'ABC', rectangle: 'ABC\nDEF', wrapped: 'A'.repeat(grid.cols - 1)};
    expect(before.text).toBe(expected[scenario]);
    expect(before.range).toBeDefined();
    if (wrapped) expect(before.range?.end).toEqual({x: 0, y: 1});
    await fitWindow(app, page, 560);
    const after = await read();
    expect(after.rows).toBeGreaterThan(before.rows);
    expect(after.text).toBe(scenario === 'rectangle' ? '' : before.text);
    const ranges = {
      linear: before.range,
      rectangle: undefined,
      wrapped: {start: {x: 1, y: 0}, end: {x: grid.cols, y: 0}}
    };
    expect(after.range).toEqual(ranges[scenario]);
  } finally {
    await terminal.dispose();
  }
}

for (const scenario of ['linear', 'rectangle', 'wrapped', 'hard break'] as const) {
  test(`selection through the public xterm API — ${scenario}`, async () => {
    test.skip(process.platform !== 'linux' || !process.env.DISPLAY, 'Requires Linux X11');
    const profile = await createIsolatedE2EEnvironment();
    try {
      await profile.seedFile({
        fileName: 'config.json5',
        configDir: profile.velocettyConfigDir,
        contents: JSON.stringify({
          config: {
            shell: '/bin/bash',
            shellArgs: ['--noprofile', '--norc', '-c', 'exec sleep 90'],
            webGLRenderer: false
          },
          plugins: [],
          localPlugins: []
        })
      });
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
      try {
        await checkSelection(app, scenario);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  });
}
