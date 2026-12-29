/** @file Wait for xterm to acquire a link before clicking once. */
import type {Page} from 'playwright';
import {waitForCondition} from './terminal-restore-probe';

/** Example: await hoverTerminalLink(page, {x,y,away}) before clicking. */
export async function hoverTerminalLink(page: Page, {x, y, away}: {x: number; y: number; away: number}) {
  // A repaint invalidates xterm’s link cache. Reacquire the range before
  // clicking, without ever repeating the activation itself.
  await waitForCondition(
    async () => {
      await page.mouse.move(x + 60, away);
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      await page.mouse.move(x, y, {steps: 3});
      return page.evaluate(
        () =>
          new Promise<boolean>((resolve) => {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(Boolean(document.querySelector('.xterm-cursor-pointer'))))
            );
          })
      );
    },
    5000,
    'Could not resolve terminal link under pointer'
  );
}
