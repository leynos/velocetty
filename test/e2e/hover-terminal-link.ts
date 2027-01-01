/**
 * @file Hover a terminal URL until xterm acquires it, then let a caller click.
 * `link-actions.e2e.test.ts` and `web-link.e2e.test.ts` use this helper so a
 * repaint cannot make their one activation miss the link range.
 */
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

/** Example: await waitForLinkLayout(page) before measuring a terminal cell. */
export async function waitForLinkLayout(page: Page) {
  await page
    .locator('.xterm-screen')
    .first()
    .evaluate(async (element) => {
      // Wait out the initial fit so xterm does not invalidate the hovered link
      // between pointer down and pointer up. Keep the cursor off the link row.
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof globalThis.setTimeout>;
        const observer = new ResizeObserver(() => {
          globalThis.clearTimeout(timer);
          timer = globalThis.setTimeout(() => {
            observer.disconnect();
            requestAnimationFrame(() => resolve());
          }, 500);
        });
        observer.observe(element);
      });
    });
}
