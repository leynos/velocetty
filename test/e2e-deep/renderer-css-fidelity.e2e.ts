/**
 * @file Packaged renderer checks for CSS Module and Tailwind chrome styles.
 *
 * Opens tabs and search in the real Electron window, then measures the
 * browser's cascade. Removing the bundle stylesheet supplies a negative
 * control for the visual assertions.
 */
import fs from 'node:fs/promises';

import {_electron, type Page} from 'playwright';
import {expect, test} from 'playwright/test';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

type ChromeStyles = {
  tabBorder: string;
  tabTextPosition: string;
  closePosition: string;
  searchPosition: string;
  searchTop: string;
};

const readChromeStyles = async (window: Page): Promise<ChromeStyles> => {
  const searchContainer = window.locator('input[aria-label="Search"]').locator('..').locator('..');
  const [tabBorder, tabTextPosition, closePosition, searchPosition, searchTop] = await Promise.all([
    window.locator('header li:last-child').evaluate((node) => getComputedStyle(node).borderLeftWidth),
    window
      .locator('header li span')
      .first()
      .evaluate((node) => getComputedStyle(node).position),
    window
      .locator('header li button[aria-label^="Close"]')
      .first()
      .evaluate((node) => getComputedStyle(node).position),
    searchContainer.evaluate((node) => getComputedStyle(node).position),
    searchContainer.evaluate((node) => getComputedStyle(node).top)
  ]);
  return {tabBorder, tabTextPosition, closePosition, searchPosition, searchTop};
};

test('packaged chrome retains scoped Tailwind styles', async () => {
  const isolatedEnvironment = await createIsolatedE2EEnvironment();
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  const softwareRendererArgs = process.platform === 'linux' ? ['--disable-gpu', '--ozone-platform=x11'] : [];
  await fs.access(pathToBinary);
  const app = await _electron.launch({
    executablePath: pathToBinary,
    args: [...launchArgs, ...softwareRendererArgs],
    env: isolatedEnvironment.env,
    timeout: 30_000
  });

  try {
    const window = await app.firstWindow({timeout: 20_000});
    await waitForRendererReady(window, 25_000);
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
    await expect(window.locator('header li')).toHaveCount(2);
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+Shift+F');
    await expect(window.locator('input[aria-label="Search"]')).toBeVisible();

    const styled = await readChromeStyles(window);
    // Chromium rounds hairlines to device pixels, so DPR 1.2 reports 0.833px.
    expect(Number(styled.tabBorder.replace('px', ''))).toBeGreaterThan(0.7);
    expect(Number(styled.tabBorder.replace('px', ''))).toBeLessThanOrEqual(1);
    expect(styled.tabTextPosition).toBe('relative');
    expect(styled.closePosition).toBe('absolute');
    expect(styled.searchPosition).toBe('absolute');
    expect(styled.searchTop).toBe('4px');

    await window.keyboard.press('Escape');
    await window.locator('.xterm-helper-textarea').last().focus();
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+D' : 'Control+Shift+D');
    const divider = window.locator('[aria-label="Resize panes"]').first();
    await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
    const dividerBox = await divider.boundingBox();
    expect(dividerBox?.height).toBeGreaterThan(100);

    await window.evaluate(() => {
      document.querySelector<HTMLLinkElement>('link[href$="bundle.css"]')?.remove();
    });
    const tabWithoutStylesheet = await window
      .locator('header li span')
      .first()
      .evaluate((node) => getComputedStyle(node).position);
    expect(tabWithoutStylesheet).not.toBe(styled.tabTextPosition);
  } finally {
    await app.close();
    await isolatedEnvironment.cleanup();
  }
});
