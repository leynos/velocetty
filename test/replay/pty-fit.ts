/**
 * @file Wait for the mounted terminal pane's resize debounce to finish.
 * `pty-session.ts` uses this before installing the probe so fixture delivery
 * starts after the terminal has settled to its measured grid.
 */
import type {Page} from 'playwright';

/** Example: waitForFit(page, 500) waits for the pane's configured resize debounce. */
export async function waitForFit(page: Page, debounceMs: number) {
  await page
    .locator('.term_wrapper')
    .first()
    .evaluate(async (wrapper, timeout) => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof globalThis.setTimeout>;
        const observer = new ResizeObserver(() => {
          globalThis.clearTimeout(timer);
          timer = globalThis.setTimeout(() => {
            observer.disconnect();
            requestAnimationFrame(() => resolve());
          }, timeout);
        });
        observer.observe(wrapper);
      });
    }, debounceMs);
}
