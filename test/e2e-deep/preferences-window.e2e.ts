/** @file Verify Preferences menu targeting against packaged windows and live terminals. */
import {asCommandId} from '../../app/utils/shared-ids';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import {expect, test} from 'playwright/test';

import {
  createIsolatedE2EEnvironment,
  resolveLaunchConfig,
  waitForRendererReady,
  withTimeout
} from '../e2e/electron-e2e-helpers';

const settingsTab = (page: Page) => page.locator('header li span[title]', {hasText: /^Settings$/});
const terminalTabs = (page: Page) => page.locator('header li span[title]').filter({hasNotText: /^Settings$/});

const processIds = (app: ElectronApplication) =>
  app.evaluate(({BrowserWindow}) =>
    BrowserWindow.getAllWindows()
      .toSorted((left, right) => left.id - right.id)
      .map((win) => Array.from(win.sessions.values(), (session) => session.pty?.pid))
  );

async function returnToTerminal(page: Page) {
  await terminalTabs(page).first().click();
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
}

async function openPreferences(app: ElectronApplication, windowIndex: number) {
  await app.evaluate(({BrowserWindow, Menu}, index) => {
    const window = BrowserWindow.getAllWindows()
      .toSorted((left, right) => left.id - right.id)
      .at(index);
    const menu = Menu.getApplicationMenu();
    const preferences = menu?.items
      .flatMap((item) => item.submenu?.items ?? [])
      .find((item) => item.label === 'Preferences...');
    if (!window || !preferences?.click) throw new Error('Expected a window and Preferences menu command');
    preferences.click(preferences, window, {});
  }, windowIndex);
}

async function openTerminalPreferences(app: ElectronApplication, page: Page) {
  // Intercept only the native selection. The right click and popup owner come from Electron.
  await app.evaluate(({Menu}) => {
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup;
      const item = this.items.find((entry) => entry.label === 'Preferences...');
      if (!options?.window || !item?.click) throw new Error('Missing terminal menu owner or Preferences');
      item.click(item, options.window, {});
    };
  });
  await page.locator('.xterm-screen').first().click({button: 'right'});
}

async function assertUnchangedWindow(app: ElectronApplication, page: Page, windowCount: number, terminalCount: number) {
  await expect(settingsTab(page)).toBeVisible();
  await expect(page.locator('input[type="search"]')).toBeFocused();
  expect(await app.windows()).toHaveLength(windowCount);
  await expect(terminalTabs(page)).toHaveCount(terminalCount);
  await expect(page.locator('.xterm')).toHaveCount(terminalCount);
}

test('Preferences targets its window, reuses Settings, and preserves live terminals', async () => {
  const profile = await createIsolatedE2EEnvironment();
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
  try {
    const first = await app.firstWindow();
    await waitForRendererReady(first, 15_000);
    await expect(first.locator('.xterm')).toHaveCount(1);
    const originalCount = 1;
    const initial = await processIds(app);
    expect(initial).toEqual([[expect.any(Number)]]);

    await openPreferences(app, 0);
    await assertUnchangedWindow(app, first, 1, originalCount);
    await returnToTerminal(first);
    await first.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
    await assertUnchangedWindow(app, first, 1, originalCount);
    expect(await processIds(app)).toEqual(initial);
    await returnToTerminal(first);
    await expect(settingsTab(first)).toHaveCount(1);

    const secondWindow = app.waitForEvent('window');
    await first.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+Shift+N');
    const second = await secondWindow;
    await waitForRendererReady(second, 15_000);
    await expect(second.locator('.xterm')).toHaveCount(1);
    const secondCount = 1;
    const both = await processIds(app);
    expect(both).toEqual([initial[0], [expect.any(Number)]]);
    await openPreferences(app, 1);
    await assertUnchangedWindow(app, second, 2, secondCount);
    await expect(settingsTab(first)).toHaveCount(1);
    await expect(terminalTabs(first)).toHaveCount(originalCount);
    await returnToTerminal(second);
    await second.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
    await assertUnchangedWindow(app, second, 2, secondCount);
    await returnToTerminal(second);
    // macOS exposes Preferences in the application menu only.
    if (process.platform !== 'darwin') {
      await openTerminalPreferences(app, second);
      await assertUnchangedWindow(app, second, 2, secondCount);
      await returnToTerminal(second);
    }
    expect(await processIds(app)).toEqual(both);
    // Deliver the first window's queued command after the second took focus.
    await app.evaluate(({BrowserWindow}, command) => {
      const [source] = BrowserWindow.getAllWindows().toSorted((left, right) => left.id - right.id);
      source?.rpc.emitter.emit('command', command);
    }, asCommandId('window:preferences'));
    await assertUnchangedWindow(app, first, 2, originalCount);
    await expect(second.locator('[inert] input[type="search"]')).toHaveCount(1);
    expect(await processIds(app)).toEqual(both);
  } finally {
    await withTimeout(app.close(), 10_000);
    await profile.cleanup();
  }
});
