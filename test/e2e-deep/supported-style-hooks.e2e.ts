/** @file Check the supported custom CSS contract against a mounted Electron terminal. */
import {_electron} from 'playwright';
import {expect, test} from 'playwright/test';

import {SUPPORTED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

test('supported selectors include the active terminal and follow full-screen events', async () => {
  const profile = await createIsolatedE2EEnvironment();
  try {
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 20_000);
      // Xvfb has no window manager. Exercise the same BrowserWindow events Electron emits on a desktop.
      const window = await app.browserWindow(page);
      await window.evaluate((win) => win.emit('enter-full-screen'));
      for (const {selector} of SUPPORTED_STYLE_HOOKS) {
        await expect(page.locator(selector).first()).toBeAttached();
      }
      await window.evaluate((win) => win.emit('leave-full-screen'));
      await expect(page.locator('.fullScreen')).toHaveCount(0);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});
