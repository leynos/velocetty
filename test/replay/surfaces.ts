/** @file Exercise output recovery without rebuilding the xterm parser. */
import type {ElectronApplication, Page} from 'playwright';
import {capture, waitForCondition} from '../e2e/terminal-restore-probe';

async function tab(page: Page) {
  const count = await page.locator('nav ul li').count();
  await page.keyboard.press('Control+Shift+T');
  await waitForCondition(async () => (await page.locator('nav ul li').count()) > count, 10_000, 'New tab missing');
}

/** Example: hide(page, app, 'hidden') returns a function that restores the original pane. */
export async function hide(page: Page, app: ElectronApplication, mode: string) {
  if (mode === 'minimized') {
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].minimize());
    await waitForCondition(
      () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMinimized()),
      5000,
      'Minimization requires a window manager'
    );
    return async () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
  }
  if (mode !== 'hidden' && mode !== 'over-pool') throw new Error('Unknown replay mode');
  await tab(page);
  if (mode === 'over-pool') await tab(page);
  await waitForCondition(async () => !(await capture.isActive(page)), 10_000, 'Pane stayed active');
  return async () => {
    await page.keyboard.press('Control+1');
    await waitForCondition(() => capture.isActive(page), 10_000, 'Original pane did not activate');
  };
}
