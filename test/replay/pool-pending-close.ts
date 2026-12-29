/**
 * @file Close a pane during a pending retry for pool-scenario.ts.
 * Capture cleanup through pool-cleanup.ts and verify the surviving panes.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {closePaneAndInspectResources, verifyPendingClose, type Cleanup} from './pool-cleanup';
import {observePendingRetryClose} from './pool-checks';
import {loseContext, synchronizeOwnerAndReadPoolHandle} from './pool-commands';
import {panes, type PaneState} from './pool-probe';
import {focusPane, settleSurvivors, waitForPanes, type PoolTimeouts} from './pool-input';

type RecordState = (name: string, mounted?: PaneState[]) => Promise<PaneState[]>;
type ClosePendingRetryRequest = {
  page: Page;
  cleanup: Cleanup[];
  record: RecordState;
  fallback: string;
  timeouts: PoolTimeouts;
};

/** Example: closePendingRetry(request) records pending-retry-closed after confirming cleanup. */
export async function closePendingRetry({page, cleanup, record, fallback, timeouts}: ClosePendingRetryRequest) {
  const current = await panes(page);
  // The recency challenge may evict the focused pane. Focus a live owner
  // rather than waiting for a passive retry to displace one.
  const index = current.findIndex((pane) => pane.visible && pane.hasContext);
  assert.ok(index !== -1, 'No live WebGL split to close');
  await focusPane(page, index, timeouts);
  const active = current[index];
  const matches = async (check: (pane: PaneState) => boolean) => {
    const mounted = await panes(page);
    return mounted.some((pane) => pane.uid === active.uid && pane.active && check(pane));
  };
  await timeouts.wait(
    () => matches((pane) => pane.hasContext),
    timeouts.conditionMs,
    'Closing split did not acquire WebGL'
  );
  await loseContext(page, active.uid);
  await timeouts.wait(
    () => matches((pane) => pane.retryPending && pane.backend === fallback),
    timeouts.conditionMs,
    'No pending loss retry'
  );
  const pools = await synchronizeOwnerAndReadPoolHandle(page);
  try {
    const result = await closePaneAndInspectResources({
      page,
      uid: active.uid,
      pools,
      close: async () => {
        await page.keyboard.press('Control+Shift+W');
        await waitForPanes(page, 2, timeouts);
      },
      pending: true
    });
    cleanup.push(result);
    verifyPendingClose(result);
    await observePendingRetryClose(current, active.uid, {
      settle: (owners) => settleSurvivors(page, owners, 'pending retry closure', timeouts),
      record
    });
  } finally {
    await pools.dispose();
  }
}
