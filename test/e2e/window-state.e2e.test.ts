/** @file Exercise Preferences in a packaged Linux app with an unreadable private store. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const packagedTest = process.env.RUN_E2E === '1' && process.platform === 'linux' ? test : test.skip;

packagedTest(
  'a damaged private store survives startup, Preferences and shutdown unchanged',
  async () => {
    const profile = await createIsolatedE2EEnvironment();
    const directory = path.join(profile.tempHome, 'private-state');
    const filename = path.join(directory, 'config.json');
    const damaged = '{"windowPosition": [50,';
    try {
      await profile.seedFile({configDir: directory, fileName: 'config.json', contents: damaged});
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      const app = await _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs, `--user-data-dir=${directory}`],
        env: profile.env,
        timeout: 20_000
      });
      try {
        expect(await app.evaluate(({app}) => app.getPath('userData'))).toBe(directory);
        const page = await app.firstWindow({timeout: 10_000});
        await waitForRendererReady(page, 15_000);
        // The menu creates another window, which reads the store a second time.
        const nextWindow = app.waitForEvent('window', {timeout: 10_000});
        await app.evaluate(({Menu}) => {
          const items = Menu.getApplicationMenu()?.items.flatMap((item) => item.submenu?.items ?? []);
          const preferences = items?.find((item) => item.label === 'Preferences...');
          if (!preferences) throw new Error('Missing Preferences menu item');
          preferences.click();
        });
        const settings = await nextWindow;
        await settings.locator('section[aria-label="Settings"] h1').waitFor({timeout: 10_000});
      } finally {
        await app.close();
      }
      expect(await readFile(filename, 'utf8')).toBe(damaged);
    } finally {
      await profile.cleanup();
    }
  },
  60_000
);
