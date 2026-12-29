/** @file Verify Preferences menu targeting against packaged windows and live terminals. */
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

async function assertUnchangedWindow(app: ElectronApplication, page: Page, windowCount: number, terminalCount: number) {
  await expect(settingsTab(page)).toBeVisible();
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

    await openPreferences(app, 0);
    await assertUnchangedWindow(app, first, 1, originalCount);
    await openPreferences(app, 0);
    await assertUnchangedWindow(app, first, 1, originalCount);
    await expect(settingsTab(first)).toHaveCount(1);

    const secondWindow = app.waitForEvent('window');
    await first.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+Shift+N');
    const second = await secondWindow;
    await waitForRendererReady(second, 15_000);
    await expect(second.locator('.xterm')).toHaveCount(1);
    const secondCount = 1;
    await openPreferences(app, 1);
    await assertUnchangedWindow(app, second, 2, secondCount);
    await expect(settingsTab(first)).toHaveCount(1);
    await expect(terminalTabs(first)).toHaveCount(originalCount);
  } finally {
    await withTimeout(app.close(), 10_000);
    await profile.cleanup();
  }
});
