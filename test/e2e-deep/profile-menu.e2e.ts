/**
 * @file Exercise the packaged Linux profile menu with overflowing tab titles.
 * An unclipped menu must remain interactive outside the strip while the title
 * stays confined to its tab.
 */
import {_electron, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

import {openSettingsTab} from './settings-layout';

const title = 'Terminal-'.repeat(36);

async function checkMenu(page: Page) {
  const trigger = page.getByRole('button', {name: 'New Tab', exact: true});
  await trigger.click();
  const item = page.getByRole('menuitem').first();
  await expect(item).toBeVisible();
  expect(
    await item.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })
  ).toBe(true);
  const bottom = await page.locator('header nav').evaluate((node) => node.getBoundingClientRect().bottom);
  expect(await page.getByRole('menu').evaluate((node) => node.getBoundingClientRect().bottom)).toBeGreaterThan(bottom);
  const label = page.locator('header li span[title]').first();
  await expect(label).toContainText(title);
  const bounds = await label.evaluate((node) => ({
    bottom: node.getBoundingClientRect().bottom,
    clipped: node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === 'hidden'
  }));
  expect(bounds.bottom).toBeLessThanOrEqual(bottom + 1);
  expect(bounds.clipped).toBe(true);
  await trigger.press('Escape');
  await expect(item).toBeHidden();
}

async function withProfile(showWindowControls: boolean, check: (page: Page) => Promise<void>) {
  test.skip(process.platform !== 'linux', 'Uses a Bash title fixture and Linux shortcut');
  const profile = await createIsolatedE2EEnvironment();
  try {
    const shellArgs = ['--noprofile', '--norc', '-c', `printf '\\033]0;${title}\\007'; read -r line`];
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({
        config: {shell: '/bin/bash', shellArgs, showWindowControls},
        plugins: [],
        localPlugins: []
      })
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      await page.locator('.xterm').first().click();
      await check(page);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
}

test('the profile menu extends below the strip while long tab titles stay clipped', async () => {
  await withProfile(true, async (page) => {
    await page.keyboard.press('Control+Shift+T');
    await expect(page.locator('header li').nth(1)).toBeVisible();
    await checkMenu(page);
  });
});

test('hiding window controls gives the shared title row back to the tabs', async () => {
  await withProfile(false, async (page) => {
    await openSettingsTab(page);
    await page.locator('header li span[title]').first().click();
    const header = page.locator('header[data-shared-row]');
    await expect(header.locator(':scope > div button')).toHaveCount(1);
    const gap = await header.evaluate((row) => {
      const nav = row.querySelector('nav');
      if (!nav) throw new Error('Missing shared tab strip');
      return row.getBoundingClientRect().right - nav.getBoundingClientRect().right;
    });
    expect(Math.abs(gap)).toBeLessThan(1);
    await header.locator('li span[title]').nth(1).click();
    await expect(page.locator('input[type="search"]')).toBeFocused();
  });
});
