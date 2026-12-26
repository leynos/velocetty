/** @file Packaged pointer and keyboard smoke test for stable root-tab moves. */
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron} from 'playwright';
import type {Page} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from './electron-e2e-helpers';

const smokeTest = process.env.RUN_E2E === '1' ? test : test.skip;
const timeoutMs = process.env.CI === 'true' ? 90_000 : 60_000;
const isMac = process.platform === 'darwin';
const newTabShortcut = isMac ? 'Meta+T' : 'Control+Shift+T';
const splitShortcut = isMac ? 'Meta+D' : 'Control+Shift+D';
const settingsShortcut = isMac ? 'Meta+,' : 'Control+,';
const railSelector = 'nav[data-velocetty-vertical-tabs]';

const terminalOrder = (page: Page) =>
  page
    .locator(`${railSelector} [data-terminal-tab-uid]`)
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-terminal-tab-uid')));

const drag = async (page: Page, sourceUid: string, targetUid: string, edge: 'top' | 'bottom') => {
  const source = page.locator(`${railSelector} [data-terminal-tab-uid="${sourceUid}"] button`).first();
  const target = page.locator(`${railSelector} [data-terminal-tab-uid="${targetUid}"]`);
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  if (!sourceBox || !targetBox) throw new Error('Rail row geometry unavailable');
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + (edge === 'top' ? 2 : targetBox.height - 2), {
    steps: 5
  });
  expect(await source.locator('..').getAttribute('data-rail-dragging')).toBe('');
  expect(await target.getAttribute('data-rail-drop')).toBe(edge === 'top' ? 'before' : 'after');
  await page.screenshot({path: path.join('dist', 'tmp', `${process.platform}_vertical_tab_drag.png`)});
  await page.mouse.up();
};

const cancelOutside = async (page: Page, sourceUid: string) => {
  const rail = page.locator(railSelector);
  const sourceBox = await rail.locator(`[data-terminal-tab-uid="${sourceUid}"] button`).first().boundingBox();
  const railBox = await rail.boundingBox();
  if (!sourceBox) throw new Error('Source geometry unavailable for outside cancellation');
  if (!railBox) throw new Error('Rail geometry unavailable for outside cancellation');
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(railBox.x + railBox.width + 30, sourceBox.y + sourceBox.height / 2, {steps: 5});
  await page.mouse.up();
};

const exerciseReorder = async (page: Page) => {
  const rail = page.locator(railSelector);
  await rail.waitFor({state: 'visible'});
  await page.keyboard.press(newTabShortcut);
  await rail.locator('li').nth(1).waitFor({state: 'visible', timeout: 10_000});
  await rail.locator('li').nth(1).locator('button').first().click();
  await page.keyboard.press(newTabShortcut);
  await rail.locator('li').nth(2).waitFor({state: 'visible', timeout: 10_000});
  const [a, b, c] = await terminalOrder(page);
  if (!a) throw new Error('First terminal tab missing');
  if (!b) throw new Error('Second terminal tab missing');
  if (!c) throw new Error('Third terminal tab missing');

  await rail.locator(`[data-terminal-tab-uid="${b}"] button`).first().click();
  await page.keyboard.press(splitShortcut);
  await page.locator('.xterm').nth(3).waitFor({state: 'attached'});
  await rail.locator(`[data-terminal-tab-uid="${c}"] button`).first().click();
  await page.keyboard.press(settingsShortcut);
  expect(await rail.locator('li').count()).toBe(4);
  await rail.locator(`[data-terminal-tab-uid="${c}"] button`).first().click();

  await drag(page, c, a, 'top');
  expect(await terminalOrder(page)).toEqual([c, a, b]);
  expect(await rail.locator('li').last().getAttribute('data-terminal-tab-uid')).toBeNull();
  expect(await rail.locator('[aria-current="page"]').getAttribute('data-rail-select-uid')).toBe(c);
  expect(await page.locator('.xterm').count()).toBe(4);
  await cancelOutside(page, c);
  expect(await terminalOrder(page)).toEqual([c, a, b]);

  const moved = rail.locator(`[data-terminal-tab-uid="${c}"] button`).first();
  await moved.focus();
  await page.keyboard.press('Alt+Shift+ArrowDown');
  expect(await terminalOrder(page)).toEqual([a, c, b]);
  expect(await moved.evaluate((button) => button === document.activeElement)).toBe(true);
  expect(await rail.getByRole('status').textContent()).toContain('position 2 of 3');

  await page.screenshot({path: path.join('dist', 'tmp', `${process.platform}_vertical_tab_reorder.png`)});
  await exerciseOverflowCancellation(page);
};

const createOverflow = async (page: Page) => {
  const rail = page.locator(railSelector);
  await page.setViewportSize({width: 450, height: 170});
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press(newTabShortcut);
    const newRow = rail.locator('[data-terminal-tab-uid]').nth(index + 3);
    await newRow.waitFor({state: 'visible', timeout: 10_000});
    await newRow.locator('button').first().click();
  }
  expect(await rail.locator('ul').evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
  return rail;
};

const exerciseOverflowCancellation = async (page: Page) => {
  const rail = await createOverflow(page);
  const beforeCancel = await terminalOrder(page);
  const newest = beforeCancel.at(-1);
  if (!newest) throw new Error('Overflow tab missing');
  const source = rail.locator(`[data-terminal-tab-uid="${newest}"] button`).first();
  const box = await source.boundingBox();
  const listBox = await rail.locator('ul').boundingBox();
  if (!box) throw new Error('Overflow row geometry unavailable');
  if (!listBox) throw new Error('Overflow list geometry unavailable');
  const scrollBefore = await rail.locator('ul').evaluate((list) => list.scrollTop);
  expect(scrollBefore).toBeGreaterThan(0);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, listBox.y + 2, {steps: 4});
  await page.waitForFunction(
    (before) => (document.querySelector('nav[data-velocetty-vertical-tabs] ul')?.scrollTop ?? before) < before,
    scrollBefore,
    {timeout: 3000}
  );
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await terminalOrder(page)).toEqual(beforeCancel);
};

smokeTest(
  'packaged vertical rail reorders roots without changing panes or Settings',
  async () => {
    const environment = await createIsolatedE2EEnvironment();
    await environment.seedFile({
      configDir: environment.velocettyConfigDir,
      fileName: 'config.json5',
      contents: '{config: {verticalTabs: true, disableAutoUpdates: true}, plugins: [], localPlugins: []}'
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({
      executablePath: pathToBinary,
      args: [...launchArgs],
      env: environment.env,
      timeout: 30_000
    });
    try {
      const page = await app.firstWindow({timeout: 15_000});
      await waitForRendererReady(page, 20_000);
      await exerciseReorder(page);
    } finally {
      try {
        await app.close();
      } finally {
        await environment.cleanup();
      }
    }
  },
  timeoutMs
);
