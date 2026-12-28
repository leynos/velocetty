/** @file Exercise output recovery without rebuilding the xterm parser. */
import type {ElectronApplication, Page} from 'playwright';
import {capture, waitForCondition} from '../e2e/terminal-restore-probe';
import {liveContexts} from './contexts';
import {waitForFit} from './pty';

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
  if (mode === 'over-pool') return split(page);
  if (mode !== 'hidden') throw new Error('Unknown replay mode');
  await tab(page);
  await waitForCondition(async () => !(await capture.isActive(page)), 10_000, 'Pane stayed active');
  return async () => {
    await page.keyboard.press('Control+1');
    await waitForCondition(() => capture.isActive(page), 10_000, 'Original pane did not activate');
  };
}

async function split(page: Page) {
  await page.keyboard.press('Control+Shift+E');
  await waitForCondition(
    async () => (await page.locator('.term_wrapper .xterm-screen:visible').count()) === 2,
    10_000,
    'Expected two visible panes'
  );
  await waitForCondition(async () => !(await capture.isActive(page)), 10_000, 'Split did not take focus');
  await waitForFit(page);
  await waitForCondition(async () => (await liveContexts(page)) === 1, 5000, 'Expected a saturated single-slot pool');
  return async () => {
    await page.keyboard.press('Control+Shift+W');
    await waitForCondition(
      async () => (await page.locator('.term_wrapper').count()) === 1,
      10_000,
      'Split stayed open'
    );
    await waitForFit(page);
    await waitForCondition(() => capture.isActive(page), 10_000, 'Original pane did not regain focus');
  };
}
