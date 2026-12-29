/**
 * @file Read the mounted terminal's active-pane state through the shared observer.
 * Replay and end-to-end helpers use the same page query.
 */
import type {Page} from 'playwright';

/** Example: isTerminalActive(page) returns false after the terminal is split or tabbed away. */
export function isTerminalActive(page: Pick<Page, 'evaluate'>) {
  return page.evaluate(() => {
    const state = globalThis.__velocettyRestoreCapture;
    if (!state) throw new Error('Terminal observer is not installed');
    state.syncSurface();
    const surface = state.terminal.element?.parentElement;
    return Boolean(surface?.closest('.term_active'));
  });
}
