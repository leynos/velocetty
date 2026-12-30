/**
 * @file Drive pane selection and layout in pool-scenario.ts and pool-pending-close.ts.
 * Use the injected wait and debounce settings for every layout transition.
 */
import type {Page} from 'playwright';
import type {waitForCondition} from '../testUtils/wait-for-condition';
import type {PoolTimeouts as Deadlines} from './pool-options';
import {allPanesFitted, selectNewPane, type ExpectedPane} from './pool-checks';
import {selectRecord} from './pool-commands';
import {panes, hasFittedRows} from './pool-probe';

export type PoolTimeouts = Deadlines & {wait: typeof waitForCondition};

/** Example: waitForPanes(page, 2, timeouts) waits for both three-record shells. */
export async function waitForPanes(page: Page, count: number, timeouts: PoolTimeouts) {
  await timeouts.wait(
    async () => {
      const state = await panes(page);
      return state.length === count && state.every((pane) => pane.records.length === 3);
    },
    timeouts.paneOutputMs,
    `Expected ${count} panes with PTY output`
  );
}

/** Example: settleLayout(page, timeouts) waits for font loading and the configured fit delay. */
export async function settleLayout(page: Page, timeouts: PoolTimeouts) {
  // Let the ResizeObserver schedule the fit before waiting its debounce.
  await page.evaluate(async (delay) => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, timeouts.fitDebounceMs);
}

/** Example: addPane(page, expected, 2, timeouts) selects the new split’s record. */
export async function addPane(page: Page, expected: Map<string, ExpectedPane>, count: number, timeouts: PoolTimeouts) {
  await waitForPanes(page, count, timeouts);
  const mounted = await panes(page);
  await selectNewPane(mounted, expected, {
    settle: async (uid) => {
      await settleLayout(page, timeouts);
      await timeouts.wait(
        () => hasFittedRows(page, uid),
        timeouts.conditionMs,
        `Initial row fit did not settle for ${uid}`
      );
    },
    select: (target) => selectRecord(page, target)
  });
  return mounted;
}

/** Example: focusPane(page, 0, timeouts) activates the first pane without a mouse selection. */
export async function focusPane(page: Page, index: number, timeouts: PoolTimeouts) {
  // Mouse selection starts on pointer down. Use xterm's real focus target to
  // change the active pane without intentionally clearing its selection.
  await page.locator('.term_wrapper textarea.xterm-helper-textarea').nth(index).focus();
  await timeouts.wait(
    async () => {
      const state = await panes(page);
      return state[index]?.active;
    },
    timeouts.conditionMs,
    'Focus did not move'
  );
}

/** Example: settleSurvivors(page, owners, reason, timeouts) checks the surviving split sizes. */
export async function settleSurvivors(page: Page, owners: string[], reason: string, timeouts: PoolTimeouts) {
  await settleLayout(page, timeouts);
  await timeouts.wait(
    async () => allPanesFitted(await panes(page), owners),
    timeouts.conditionMs,
    `Split panes did not reach their proposed dimensions after ${reason}`
  );
}
