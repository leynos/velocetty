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

async function selectBeforeFit(term: Terminal, rectangle: boolean) {
  term.reset();
  await new Promise<void>((resolve) => term.write('ABC\r\nDEFGH', resolve));
  // ABC and DEF can also be copied by selecting a three-column rectangle.
  term.select(0, 0, rectangle ? term.cols + 3 : 3);
  const initial = term.rows;
  const listener = term.onResize(({rows}) => {
    if (rows === initial) return;
    listener.dispose();
    // Exercise the 6.0 clearing behaviour even on a 5.3 package. Only
    // the production fit wrapper can restore the selection afterwards.
    if (term.hasSelection()) term.clearSelection();
  });
  return {
    buffer: term.buffer.active.type,
    rows: initial,
    text: term.getSelection(),
    range: term.getSelectionPosition()
  };
}

async function checkHardBreak(page: Page, terminal: JSHandle<Terminal>) {
  const {left, top, height} = await terminal.evaluate(async (term) => {
    term.reset();
    await new Promise<void>((resolve) => term.write('ABC\r\nDEF', resolve));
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
  // A public length-based selection ends on the preceding row, omitting the hard break.
  const api = await terminal.evaluate((term) => {
    term.select(0, 0, term.cols);
    return {text: term.getSelection(), range: term.getSelectionPosition(), cols: term.cols};
  });
  expect(api.range).toEqual({start: {x: 0, y: 0}, end: {x: api.cols, y: 0}});
  expect(api.text).toBe('ABC');
}

async function checkSelection(app: ElectronApplication, scenario: string) {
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
    if (scenario === 'hard break') return await checkHardBreak(page, terminal);
    const ambiguous = scenario === 'ambiguous rectangle';
    const before = await terminal.evaluate(selectBeforeFit, ambiguous);
    expect(before.buffer).toBe('normal');
    expect(before.text).toBe(ambiguous ? 'ABC\nDEF' : 'ABC');
    expect(before.range).toBeDefined();
    await fitWindow(app, page, 560);
    const after = await terminal.evaluate((term) => ({
      rows: term.rows,
      text: term.getSelection(),
      range: term.getSelectionPosition()
    }));
    expect(after.rows).toBeGreaterThan(before.rows);
    expect(after.text).toBe(ambiguous ? '' : before.text);
    expect(after.range).toEqual(ambiguous ? undefined : before.range);
  } finally {
    await terminal.dispose();
  }
}

for (const scenario of ['verified text and range', 'ambiguous rectangle', 'hard break']) {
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
