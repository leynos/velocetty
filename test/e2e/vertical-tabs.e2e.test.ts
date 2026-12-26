/** @file Packaged smoke test and per-platform screenshot for the bundled tab rail. */
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const smokeTest = process.env.RUN_E2E === '1' ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 90_000 : 60_000;

const configText = (verticalTabs: boolean, backgroundColor = '#000000') =>
  `{config: {verticalTabs: ${verticalTabs}, backgroundColor: '${backgroundColor}', disableAutoUpdates: true}, plugins: [], localPlugins: []}`;

const launch = async (environment: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>) => {
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  const app = await _electron.launch({
    executablePath: pathToBinary,
    args: [...launchArgs],
    env: environment.env,
    timeout: 30_000
  });
  const page = await app.firstWindow({timeout: 15_000});
  await waitForRendererReady(page, 20_000);
  return {app, page};
};

const assertSingleRail = async (page: Page) => {
  const rail = page.locator('nav[data-velocetty-vertical-tabs]');
  await rail.waitFor({state: 'visible', timeout: 15_000});
  expect(await page.locator('header nav').count()).toBe(1);
  expect(await rail.locator('li').count()).toBeGreaterThanOrEqual(1);
  const newTab = rail.getByRole('button', {name: 'New Tab'});
  expect(await newTab.isVisible()).toBe(true);
  const newTabBox = await newTab.boundingBox();
  const railBox = await rail.boundingBox();
  expect(newTabBox).not.toBeNull();
  expect(railBox).not.toBeNull();
  expect(newTabBox?.y).toBeGreaterThanOrEqual(railBox?.y ?? 0);
  expect((newTabBox?.y ?? 0) + (newTabBox?.height ?? 0)).toBeLessThanOrEqual(
    (railBox?.y ?? 0) + (railBox?.height ?? 0)
  );
  const geometry = await page.evaluate(() => {
    const rail = document.querySelector('nav[data-velocetty-vertical-tabs]');
    const surface = document.querySelector('[data-velocetty-surface-host]');
    if (!rail || !surface) return null;
    return {railRight: rail.getBoundingClientRect().right, surfaceLeft: surface.getBoundingClientRect().left};
  });
  expect(geometry).not.toBeNull();
  expect(geometry?.surfaceLeft).toBeGreaterThanOrEqual(geometry?.railRight ?? 0);
  return rail;
};

smokeTest(
  'packaged vertical rail activates offline, toggles cleanly, and survives restart',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    const configPath = await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      fileName: 'config.json5',
      contents: configText(true)
    });
    let app: ElectronApplication | null = null;
    try {
      let launched = await launch(environment);
      app = launched.app;
      let rail = await assertSingleRail(launched.page);
      await launched.page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
      await rail.locator('li').nth(1).waitFor({state: 'visible', timeout: 10_000});
      expect(await rail.locator('li').count()).toBe(2);
      await launched.page.screenshot({path: path.join('dist', 'tmp', `${process.platform}_vertical_tabs.png`)});
      await rail.getByRole('button', {name: 'New Tab'}).click();
      await launched.page.getByRole('menu').waitFor({state: 'visible', timeout: 5000});
      await launched.page.keyboard.press('Escape');

      await launched.page.keyboard.press(process.platform === 'darwin' ? 'Meta+D' : 'Control+Shift+D');
      await launched.page.locator('.xterm').nth(2).waitFor({state: 'attached', timeout: 10_000});
      expect(await rail.locator('li').count()).toBe(2);

      for (let index = 0; index < 8; index += 1) {
        await launched.page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
        await rail
          .locator('li')
          .nth(index + 2)
          .waitFor({state: 'visible', timeout: 10_000});
      }
      const scrollBox = await rail.locator('ul').boundingBox();
      const activeBox = await rail.locator('[aria-current="page"]').boundingBox();
      expect(scrollBox).not.toBeNull();
      expect(activeBox).not.toBeNull();
      expect(activeBox?.y).toBeGreaterThanOrEqual(scrollBox?.y ?? 0);
      expect((activeBox?.y ?? 0) + (activeBox?.height ?? 0)).toBeLessThanOrEqual(
        (scrollBox?.y ?? 0) + (scrollBox?.height ?? 0)
      );

      await launched.page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,');
      const closeSettings = rail.getByRole('button', {name: 'Close Settings'});
      await closeSettings.waitFor({state: 'visible', timeout: 10_000});
      expect(await rail.locator('li').count()).toBe(11);
      await closeSettings.click();
      await closeSettings.waitFor({state: 'detached', timeout: 10_000});

      await Bun.write(configPath, configText(false));
      await rail.waitFor({state: 'detached', timeout: 10_000});
      expect(await launched.page.locator('header nav').count()).toBe(1);

      await Bun.write(configPath, configText(true, '#223344'));
      rail = await assertSingleRail(launched.page);
      await launched.page.waitForFunction(
        () =>
          document.querySelector('nav[data-velocetty-vertical-tabs]')?.getAttribute('style')?.includes('34, 51, 68'),
        null,
        {timeout: 10_000}
      );

      await app.close();
      app = null;
      launched = await launch(environment);
      app = launched.app;
      await assertSingleRail(launched.page);
    } finally {
      try {
        await app?.close();
      } finally {
        await environment.cleanup();
      }
    }
  },
  timeoutMs
);
