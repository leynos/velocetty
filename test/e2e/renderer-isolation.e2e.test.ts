/** @file Check the real terminal document and its sandboxed preload. */
import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';
const launchTest = process.env.RUN_E2E === '1' ? test : test.skip;

launchTest(
  'start a terminal with only the restricted renderer bridge',
  async () => {
    const profile = await createIsolatedE2EEnvironment();
    try {
      const {pathToBinary, launchArgs} = resolveLaunchConfig();
      const app = await _electron.launch({
        executablePath: pathToBinary,
        args: [...launchArgs],
        env: {...profile.env, RUN_E2E: '1'}
      });
      try {
        const page = await app.firstWindow({timeout: 60_000});
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.name));
        await waitForRendererReady(page, 45_000);
        expect(
          await page.evaluate(() => ['require', 'process', 'ipcRenderer'].filter((key) => key in globalThis))
        ).toEqual([]);
        expect(await page.evaluate(() => Object.keys(globalThis.velocetty ?? {}))).toContain('onReady');
        await page.locator('.xterm').first().waitFor({state: 'visible'});
        expect(
          await page.evaluate(() =>
            ['send', 'sendSync', 'invoke', 'ipcRenderer'].filter((key) => key in (globalThis.velocetty ?? {}))
          )
        ).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await app.close();
      }
    } finally {
      await profile.cleanup();
    }
  },
  125_000
);
