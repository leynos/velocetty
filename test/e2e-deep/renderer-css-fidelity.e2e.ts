/**
 * @file Packaged renderer checks for CSS Module and Tailwind chrome styles.
 *
 * Opens tabs and search in the real Electron window, then measures the
 * browser's cascade. Removing the bundle stylesheet supplies a negative
 * control for the visual assertions.
 */
import fs from 'node:fs/promises';

import {_electron, type ElectronApplication, type Page} from 'playwright';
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

const linux = process.platform === 'linux';

async function assertDivider(page: Page) {
  const divider = page.getByRole('separator', {name: 'Resize panes'}).first();
  await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
  const error = await divider.evaluate((node) => {
    const pane = node.parentElement?.getBoundingClientRect();
    if (!pane || pane.height === 0) throw new Error('Missing split container');
    const handle = node.getBoundingClientRect();
    return Math.max(
      Math.abs(handle.top - pane.top),
      Math.abs(handle.bottom - pane.bottom),
      Math.abs(handle.width - 11),
      Math.abs(handle.x + handle.width / 2 - (pane.x + pane.width / 2))
    );
  });
  expect(error).toBeLessThanOrEqual(1);
}

// Limit snapshots to the separator, close icon and divider. Real shell text
// and operating-system font rasterization are outside these two invariants.
async function assertCrop(page: Page, name: string, clip: {x: number; y: number; width: number; height: number}) {
  await expect(page).toHaveScreenshot(name, {clip, animations: 'disabled', threshold: 0, maxDiffPixels: 0});
}

async function checkNarrowTabs(page: Page) {
  await page.setViewportSize({width: 450, height: 317});
  const tabs = page.locator('header li');
  for (let count = 3; count <= 7; count++) {
    await page.keyboard.press('Control+Shift+T');
    await expect(tabs).toHaveCount(count);
    await tabs.last().click();
  }
  const measurements = await tabs.evaluateAll((elements) =>
    elements.map((element) => {
      const {left, right, width} = element.getBoundingClientRect();
      return {left, right, width, viewport: innerWidth};
    })
  );
  for (const {left, right, width, viewport} of measurements) {
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(viewport);
    expect(Math.abs(width - 47)).toBeLessThanOrEqual(1);
  }
}

async function checkSplitAndResize(page: Page) {
  await page.keyboard.press('Escape');
  await page.locator('.xterm-helper-textarea').last().focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+D' : 'Control+Shift+D');
  await assertDivider(page);
  if (!linux) return;
  const clip = {x: 439, y: 165, width: 22, height: 128};
  await assertCrop(page, 'split-rule.png', clip);
  const reset = await page.addStyleTag({content: 'hr[aria-label="Resize panes"] { height: 0 !important; }'});
  try {
    await expect(page).not.toHaveScreenshot('split-rule.png', {clip, threshold: 0, maxDiffPixels: 0});
  } finally {
    await reset.evaluate((element) => {
      if (element instanceof Element) element.remove();
    });
  }
  await page.setViewportSize({width: 780, height: 480});
  await assertDivider(page);
  await checkNarrowTabs(page);
}

async function checkSearchTypography(window: Page, uiFontFamily: string, timeoutMs = 5000) {
  const searchBox = window.locator('input[aria-label="Search"]').locator('..');
  await expect(searchBox).toHaveCSS('border-radius', '2px');
  await expect(searchBox.locator('..')).toHaveCSS('border-radius', '2px');

  const input = window.getByRole('textbox', {name: 'Search'});
  await expect(input).toBeFocused();
  await expect(input).toHaveCSS('font-family', uiFontFamily, {timeout: timeoutMs});
  const typography = await input.evaluate((node) => {
    const style = getComputedStyle(node);
    return {size: Number(style.fontSize.replace('px', '')), line: style.lineHeight};
  });
  expect.soft(typography.size).toBeCloseTo(13.333, 1);
  expect.soft(typography.line).toBe('normal');
}

async function checkNotificationBadge(app: ElectronApplication, window: Page) {
  await app.evaluate(({app}) => {
    const target = app.getLastFocusedWindow();
    if (!target) throw new Error('Missing terminal window');
    target.rpc.emit('add notification', {text: '51x10', url: null, dismissable: false});
  });
  const badge = window.getByTestId('notification-indicator').filter({hasText: '51x10'});
  await expect(badge).toBeVisible();
  const chromeFont = await window.locator('header').evaluate((node) => getComputedStyle(node).fontFamily);
  await expect(badge).toHaveCSS('font-family', chromeFont);
  const metrics = await badge.evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.fontSize, style.lineHeight, style.padding, style.marginLeft];
  });
  expect(metrics).toEqual(['12px', 'normal', '8px 14px 9px', '10px']);
}

test('packaged chrome retains scoped Tailwind styles', async () => {
  const isolatedEnvironment = await createIsolatedE2EEnvironment();
  const configPath = await isolatedEnvironment.seedFile({
    configDir: isolatedEnvironment.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({config: {uiFontFamily: 'serif'}})
  });
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  const softwareRendererArgs = linux ? ['--disable-gpu', '--ozone-platform=x11', '--force-device-scale-factor=1'] : [];
  await fs.access(pathToBinary);
  const app = await _electron.launch({
    executablePath: pathToBinary,
    args: [...launchArgs, ...softwareRendererArgs],
    env: isolatedEnvironment.env,
    cwd: isolatedEnvironment.tempHome,
    timeout: 30_000
  });

  try {
    const window = await app.firstWindow({timeout: 20_000});
    await waitForRendererReady(window, 25_000);
    if (linux) await window.setViewportSize({width: 900, height: 600});
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
    await expect(window.locator('header li')).toHaveCount(2);
    if (linux) {
      await window.locator('header li').first().hover();
      await assertCrop(window, 'tab-close.png', {x: 386, y: 41, width: 48, height: 43});
    }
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
    await checkSearchTypography(window, 'serif');
    await fs.writeFile(configPath, JSON.stringify({config: {uiFontFamily: 'monospace'}}), 'utf8');
    await checkSearchTypography(window, 'monospace', 10_000);
    await checkNotificationBadge(app, window);
    await checkSplitAndResize(window);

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
