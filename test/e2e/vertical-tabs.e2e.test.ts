/** @file Packaged smoke test and per-platform screenshot for the bundled tab rail. */
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {ElectronApplication, Page} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const smokeTest = process.env.RUN_E2E === '1' ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 90_000 : 60_000;
const isMac = process.platform === 'darwin';
const newTabShortcut = isMac ? 'Meta+T' : 'Control+Shift+T';
const splitShortcut = isMac ? 'Meta+D' : 'Control+Shift+D';
const settingsShortcut = isMac ? 'Meta+,' : 'Control+,';

const configText = (verticalTabs: boolean, backgroundColor = '#000000') =>
  `{config: {verticalTabs: ${verticalTabs}, backgroundColor: '${backgroundColor}', disableAutoUpdates: true}, plugins: [], localPlugins: ['rail-observer']}`;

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

const assertNewTabInsideRail = async (page: Page) => {
  const rail = page.locator('nav[data-velocetty-vertical-tabs]');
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
};

const assertSurfaceOutsideRail = async (page: Page) => {
  const geometry = await page.evaluate(() => {
    const rail = document.querySelector('nav[data-velocetty-vertical-tabs]');
    const surface = document.querySelector('[data-velocetty-surface-host]');
    if (!rail || !surface) return null;
    return {railRight: rail.getBoundingClientRect().right, surfaceLeft: surface.getBoundingClientRect().left};
  });
  expect(geometry).not.toBeNull();
  expect(geometry?.surfaceLeft).toBeGreaterThanOrEqual(geometry?.railRight ?? 0);
};

const assertSingleRail = async (page: Page) => {
  const rail = page.locator('nav[data-velocetty-vertical-tabs]');
  await rail.waitFor({state: 'visible', timeout: 15_000});
  expect(await page.locator('header nav').count()).toBe(1);
  expect(await rail.locator('li').count()).toBeGreaterThanOrEqual(1);
  await assertNewTabInsideRail(page);
  await assertSurfaceOutsideRail(page);
  return rail;
};

const assertActiveRowVisible = async (page: Page) => {
  const scrollBox = await page.locator('nav[data-velocetty-vertical-tabs] ul').boundingBox();
  const activeBox = await page.locator('nav[data-velocetty-vertical-tabs] [aria-current="page"]').boundingBox();
  expect(scrollBox).not.toBeNull();
  expect(activeBox).not.toBeNull();
  expect(activeBox?.y).toBeGreaterThanOrEqual(scrollBox?.y ?? 0);
  // Fractional CSS pixels can straddle the viewport edge by less than one pixel.
  expect((activeBox?.y ?? 0) + (activeBox?.height ?? 0)).toBeLessThanOrEqual(
    (scrollBox?.y ?? 0) + (scrollBox?.height ?? 0) + 1
  );
};

const exerciseTabsAndOverflow = async (page: Page) => {
  const rail = await assertSingleRail(page);
  await rail.locator('li[data-observed-row="true"]').first().waitFor({state: 'visible', timeout: 5000});
  await page.keyboard.press(newTabShortcut);
  await rail.locator('li').nth(1).waitFor({state: 'visible', timeout: 10_000});
  expect(await rail.locator('li').count()).toBe(2);
  await page.screenshot({path: path.join('dist', 'tmp', `${process.platform}_vertical_tabs.png`)});
  await rail.getByRole('button', {name: 'New Tab'}).click();
  await page.getByRole('menu').waitFor({state: 'visible', timeout: 5000});
  await page.keyboard.press('Escape');

  await page.keyboard.press(splitShortcut);
  await page.locator('.xterm').nth(2).waitFor({state: 'attached', timeout: 10_000});
  expect(await rail.locator('li').count()).toBe(2);
  await page.setViewportSize({width: 450, height: 150});
  await page.keyboard.press(newTabShortcut);
  await rail.locator('li').nth(2).waitFor({state: 'visible', timeout: 10_000});
  const hasOverflow = await rail.locator('ul').evaluate((list) => list.scrollHeight > list.clientHeight);
  expect(hasOverflow).toBe(true);
  await assertActiveRowVisible(page);
  await page.setViewportSize({width: 450, height: 317});
};

const exerciseSettings = async (page: Page) => {
  const rail = page.locator('nav[data-velocetty-vertical-tabs]');
  await page.keyboard.press(settingsShortcut);
  const closeSettings = rail.getByRole('button', {name: 'Close Settings'});
  await closeSettings.waitFor({state: 'visible', timeout: 10_000});
  expect(await rail.locator('li').count()).toBe(4);
  await closeSettings.click();
  await closeSettings.waitFor({state: 'detached', timeout: 10_000});
};

const observeRetainedTerminals = async (app: ElectronApplication, page: Page) => {
  const retained = await app.evaluateHandle(({BrowserWindow}) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!('sessions' in window)) throw new Error('Missing window sessions');
    const sessions = window.sessions;
    if (!(sessions instanceof Map)) throw new Error('Missing session registry');
    const original = new Map(sessions);
    return () => ({
      sameRegistry: window.sessions === sessions,
      count: sessions.size,
      expected: original.size,
      sameSessions: [...original].every(([uid, session]) => sessions.get(uid) === session)
    });
  });
  const terminals = await page.locator('.xterm').elementHandles();
  return async () => {
    const report = await retained.evaluate((check) => check());
    expect(report.sameRegistry).toBe(true);
    expect(report.expected).toBeGreaterThan(0);
    expect(report.count).toBe(report.expected);
    expect(report.sameSessions).toBe(true);
    expect(terminals.length).toBeGreaterThan(0);
    for (const terminal of terminals) expect(await terminal.evaluate((node) => node.isConnected)).toBe(true);
  };
};

const exerciseLiveToggle = async (app: ElectronApplication, page: Page, configPath: string) => {
  const assertRetained = await observeRetainedTerminals(app, page);
  const rail = page.locator('nav[data-velocetty-vertical-tabs]');
  await Bun.write(configPath, configText(false));
  await rail.waitFor({state: 'detached', timeout: 10_000});
  expect(await page.locator('header nav').count()).toBe(1);

  await assertRetained();
  await Bun.write(configPath, configText(true, '#223344'));
  await assertSingleRail(page);
  await page.waitForFunction(
    () => document.querySelector('nav[data-velocetty-vertical-tabs]')?.getAttribute('style')?.includes('34, 51, 68'),
    null,
    {timeout: 10_000}
  );
  await assertRetained();
};

const runPackagedSmoke = async () => {
  const environment = await createIsolatedE2EEnvironment();
  // The decorator exposes its inner node through onDecorated, not the outer class ref.
  await Bun.write(
    path.join(environment.velocettyConfigDir, 'plugins', 'local', 'rail-observer', 'index.js'),
    `
    exports.getTabProps = (_tab, _parent, props) => ({
      ...props,
      onDecorated(element) {
        if (element instanceof HTMLLIElement) element.dataset.observedRow = 'true';
      }
    });
  `
  );
  const configPath = await environment.seedFile({
    configDir: environment.velocettyConfigDir,
    fileName: 'config.json5',
    contents: configText(true)
  });
  let app: ElectronApplication | null = null;
  try {
    let launched = await launch(environment);
    app = launched.app;
    const failures: string[] = [];
    launched.page.on('console', (message) => {
      if (/destroy is not a function|useEffect must not return|Plugins decorating/.test(message.text())) {
        failures.push(message.text());
      }
    });
    await exerciseTabsAndOverflow(launched.page);
    await exerciseSettings(launched.page);
    await exerciseLiveToggle(app, launched.page, configPath);
    expect(failures).toEqual([]);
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
};

smokeTest(
  'packaged vertical rail activates offline, toggles cleanly, and survives restart',
  runPackagedSmoke,
  timeoutMs
);
