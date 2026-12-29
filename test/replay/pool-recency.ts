/**
 * @file Verify LRU eviction through an injected renderer-request seam.
 *
 * `runRecencyChallenge` installs the shared browser instrumentation, then passes
 * its explicit capture, detach, synchronize and acquire ports to
 * `forceRecencyChallenge`. The command makes live changes; `verifyRecency` is a
 * read-only verdict over the captured membership and attached renderer IDs.
 */
import assert from 'node:assert/strict';
import type {JSHandle, Page} from 'playwright';
import {readMounted, type Mounted} from './pool-mounted';
import {installPoolCapture, type RendererRequestPorts} from './pool-instrumentation';
import {installPassiveRetry, verifyPassiveRetry, type PassiveRetry} from './pool-passive-retry';
import {waitForCondition} from '../e2e/terminal-restore-probe';

export type Recency = {
  refreshed: string;
  newest: string;
  contender: string;
  released: boolean;
  reinserted: boolean;
  passive: PassiveRetry;
  members: string[];
  attached: string[];
};

type InstrumentedChallenge = {
  instrumentation: {uid: string; ports: RendererRequestPorts};
  passiveRetry: ReturnType<typeof installPassiveRetry>;
};

/** Example: release B, refresh A, then explicitly acquire C to distinguish LRU from FIFO. */
export function forceRecencyChallenge(mounted: Mounted[], {instrumentation, passiveRetry}: InstrumentedChallenge) {
  // Playwright serializes this callback without its module scope.
  const {ports: injected} = instrumentation;
  function eligibleParticipants() {
    const owners = mounted.filter((pane) => pane.webglAddon);
    if (owners.length !== 2) return;
    const [older, newer] = owners;
    // A renderer retry can change ownership between Playwright evaluations.
    if (instrumentation.uid !== newer.props.uid) return;
    const contender = mounted.find((pane) => !pane.webglAddon);
    if (!contender) return;
    const eligible = [newer, contender].every((pane) => pane.isPaneVisible() && pane.canUseWebGLRenderer());
    return eligible ? {older, newer, contender} : undefined;
  }
  function ownerIds(included: (pane: Mounted) => boolean) {
    return Array.from(
      mounted.filter((pane) => included(pane)),
      (pane) => pane.props.uid
    );
  }

  const participants = eligibleParticipants();
  if (!participants) return;
  const {older, newer, contender} = participants;

  // A pending contender may wait for a free slot without invoking ensure. Read
  // the pool through a visible owner, then issue the retry as its own command.
  const pool = injected.synchronizeOwnerAndReadPool(newer);
  if (!pool) return;

  const command = passiveRetry.trigger(contender, pool);
  const passive = passiveRetry.read(command);

  injected.detach(newer);
  const released = !pool.has(newer.props.uid);
  injected.requestAcquisition(newer, pool);
  const reinserted = pool.has(newer.props.uid);
  injected.synchronize(older);
  injected.requestAcquisition(contender, pool);
  return {
    refreshed: older.props.uid,
    newest: newer.props.uid,
    contender: contender.props.uid,
    released,
    reinserted,
    passive,
    members: ownerIds((pane) => pool.has(pane.props.uid)),
    attached: ownerIds((pane) => Boolean(pane.webglAddon))
  };
}

function poolCaptureUid(mounted: Mounted[]) {
  return mounted.filter((pane) => pane.webglAddon)[1]?.props.uid ?? null;
}

async function tryRecencyChallenge(
  mounted: JSHandle<Mounted[]>,
  passiveRetry: JSHandle<ReturnType<typeof installPassiveRetry>>
) {
  const uid = await mounted.evaluate(poolCaptureUid);
  if (!uid) return;
  const instrumentation = await mounted.evaluateHandle<ReturnType<typeof installPoolCapture>, string>(
    installPoolCapture,
    uid
  );
  try {
    return await mounted.evaluate(forceRecencyChallenge, {instrumentation, passiveRetry});
  } finally {
    await instrumentation.evaluate((capture) => capture.stop());
    await instrumentation.dispose();
  }
}

/** Example: retry with a fresh owner selection if the renderer pool changed during capture. */
export async function runRecencyChallenge(page: Page, timeoutMs: number) {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    const passiveRetry = await page.evaluateHandle(installPassiveRetry);
    try {
      let result: Recency | undefined;
      await waitForCondition(
        async () => {
          result = await tryRecencyChallenge(mounted, passiveRetry);
          return Boolean(result);
        },
        timeoutMs,
        'No eligible recency challenge for pool pressure'
      );
      assert.ok(result);
      return result;
    } finally {
      await passiveRetry.dispose();
    }
  } finally {
    await mounted.dispose();
  }
}

/** For example, FIFO would drop the refreshed owner and leave the newest insertion in the pool. */
export function verifyRecency(result: Recency) {
  verifyPassiveRetry(result.passive);
  assert.ok(result.released, 'Could not release newer owner');
  assert.ok(result.reinserted, 'Could not reinsert newer owner');
  const expected = [result.refreshed, result.contender].toSorted();
  assert.equal(new Set([...expected, result.newest]).size, 3, 'Expected three distinct pane owners');
  assert.deepEqual(result.members.toSorted(), expected, 'Wrong eviction after a recency change');
  assert.deepEqual(result.attached.toSorted(), expected, 'Mounted renderers disagree with pool membership');
}
