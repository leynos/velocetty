/**
 * @file Hide and restore the terminal pane for rapid replay visibility scenarios.
 * The waits ensure the pane's measured bounds and opacity have returned before
 * `rapid-run.ts` compares captures. `rapid-capture.ts` provides the reference
 * bounds, while replay helpers handle PTY fitting and terminal visibility.
 */
import type {Page} from 'playwright';
import {capture as terminalCapture, waitForCondition} from '../e2e/terminal-restore-probe';
import {waitForFit} from '../replay/pty-fit';
import {defaultPtyTimeouts} from '../replay/pty-options';
import type {RapidMode} from './rapid-arguments';
import {screenBounds} from './rapid-capture';

/** Example: waitForReferencePresentation(page, bounds, opacity) waits for both properties. */
export async function waitForReferencePresentation(
  page: Page,
  expected: Awaited<ReturnType<typeof screenBounds>>,
  expectedOpacity: string
) {
  await waitForCondition(
    async () => {
      const actual = await screenBounds(page);
      return (
        Math.abs(expected.x - actual.x) < 0.5 &&
        Math.abs(expected.y - actual.y) < 0.5 &&
        Math.abs(expected.width - actual.width) < 0.5 &&
        Math.abs(expected.height - actual.height) < 0.5
      );
    },
    10_000,
    'Original terminal did not return to its reference bounds'
  );
  await waitForCondition(
    async () => (await terminalCapture.opacity(page)) === expectedOpacity,
    10_000,
    'Original terminal opacity did not return to its reference value'
  );
}

/** Example: hideInExistingTab(page) returns the action that reactivates the first tab. */
export async function hideInExistingTab(page: Page) {
  await page.keyboard.press('Control+2');
  await waitForCondition(
    async () => !(await terminalCapture.isActive(page)),
    10_000,
    'Original pane stayed active in its existing-tab hidden replay'
  );
  return async () => {
    await page.keyboard.press('Control+1');
    await waitForCondition(
      () => terminalCapture.isActive(page),
      10_000,
      'Original pane did not reactivate from its existing-tab hidden replay'
    );
  };
}

/** Example: restoreSurface(page, restore, mode) waits for a hidden terminal to fit. */
export async function restoreSurface(page: Page, restore: () => Promise<void>, mode: RapidMode) {
  if (mode === 'hidden') {
    const fit = waitForFit(page, defaultPtyTimeouts.fitDebounceMs);
    await restore();
    await fit;
    return;
  }
  await restore();
}
