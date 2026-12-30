/**
 * @file Exercise output recovery without rebuilding the xterm parser.
 * recovery.ts drives window, tab and split operations here to exercise real restore
 * and fit behaviour.
 */
import type {ElectronApplication, Page} from 'playwright';
import {isTerminalActive} from '../testUtils/terminal-active';
import {waitForCondition} from '../testUtils/wait-for-condition';
import {liveContexts} from './contexts';
import {waitForFit} from './pty-fit';
import {defaultPtyTimeouts} from './pty-options';

async function tab(page: Page) {
  const count = await page.locator('nav ul li').count();
  await page.keyboard.press('Control+Shift+T');
  await waitForCondition(async () => (await page.locator('nav ul li').count()) > count, 10_000, 'New tab missing');
}

export type RecoveryMode = 'hidden' | 'minimized' | 'over-pool';

/** Example: hide(page, app, 'hidden') returns a function that restores the original pane. */
export async function hide(page: Page, app: ElectronApplication, mode: RecoveryMode) {
  switch (mode) {
    case 'minimized': {
      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].minimize());
      await waitForCondition(
        () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMinimized()),
        5000,
        'Minimization requires a window manager'
      );
      return async () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].restore());
    }
    case 'over-pool': {
      return split(page);
    }
    case 'hidden': {
      return hideTab(page);
    }
  }
}

async function hideTab(page: Page) {
  await tab(page);
  await waitForCondition(async () => !(await isTerminalActive(page)), 10_000, 'Pane stayed active');
  return async () => {
    await page.keyboard.press('Control+1');
    await waitForCondition(() => isTerminalActive(page), 10_000, 'Original pane did not activate');
  };
}

/** Example: openSplit(page) reproduces the pool geometry even with WebGL disabled. */
export async function openSplit(page: Page) {
  await page.keyboard.press('Control+Shift+E');
  await waitForCondition(
    async () => (await page.locator('.term_wrapper .xterm-screen:visible').count()) === 2,
    10_000,
    'Expected two visible panes'
  );
  await waitForCondition(async () => !(await isTerminalActive(page)), 10_000, 'Split did not take focus');
  await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
}

async function split(page: Page) {
  await openSplit(page);
  await waitForCondition(async () => (await liveContexts(page)) === 1, 5000, 'Expected a saturated single-slot pool');
  return async () => {
    await page.keyboard.press('Control+Shift+W');
    await waitForCondition(
      async () => (await page.locator('.term_wrapper').count()) === 1,
      10_000,
      'Split stayed open'
    );
    await waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
    await waitForCondition(() => isTerminalActive(page), 10_000, 'Original pane did not regain focus');
  };
}
