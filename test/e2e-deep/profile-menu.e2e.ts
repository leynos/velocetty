/**
 * @file Exercise the packaged Linux profile menu with overflowing tab titles.
 * An unclipped menu must remain interactive outside the strip while the title
 * stays confined to its tab.
 */
import {_electron, type Page} from 'playwright';
import {expect, test} from 'playwright/test';
import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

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

test('the profile menu extends below the strip while long tab titles stay clipped', async () => {
  test.skip(process.platform !== 'linux', 'Uses a Bash title fixture and Linux shortcut');
  const profile = await createIsolatedE2EEnvironment();
  try {
    const shellArgs = ['--noprofile', '--norc', '-c', `printf '\\033]0;${title}\\007'; read -r line`];
    await profile.seedFile({
      configDir: profile.velocettyConfigDir,
      fileName: 'config.json5',
      contents: JSON.stringify({config: {shell: '/bin/bash', shellArgs}, plugins: [], localPlugins: []})
    });
    const {pathToBinary, launchArgs} = resolveLaunchConfig();
    const app = await _electron.launch({executablePath: pathToBinary, args: [...launchArgs], env: profile.env});
    try {
      const page = await app.firstWindow();
      await waitForRendererReady(page, 15_000);
      await page.locator('.xterm').first().click();
      await page.keyboard.press('Control+Shift+T');
      await expect(page.locator('header li').nth(1)).toBeVisible();
      await checkMenu(page);
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
});
