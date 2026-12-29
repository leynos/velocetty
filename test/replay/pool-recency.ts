/**
 * @file Verify LRU eviction through an injected renderer-request seam.
 *
 * `runRecencyChallenge` installs the shared browser instrumentation, then passes
 * its explicit capture, detach, synchronize and acquire ports to
 * `forceRecencyChallenge`. The command makes live changes; `verifyRecency` is a
 * read-only verdict over the captured membership and attached renderer IDs.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {readMounted, type Mounted, type Pool} from './pool-mounted';
import {installPaneInstrumentation, type PaneInstrumentationOptions, type PassiveRetry} from './pool-instrumentation';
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

type InstrumentedPorts = Pick<ReturnType<typeof installPaneInstrumentation>, 'ports' | 'observePassiveRetry'> & {
  read: () => {pool: Pool | null};
};

/** Example: release B, refresh A, then explicitly acquire C to distinguish LRU from FIFO. */
export function forceRecencyChallenge(mounted: Mounted[], instrumented: InstrumentedPorts) {
  // Playwright serializes this callback without its module scope.
  const {ports: injected} = instrumented;
  function eligibleParticipants() {
    const owners = mounted.filter((pane) => pane.webglAddon);
    if (owners.length !== 2) return;
    const [older, newer] = owners;
    const contender = mounted.find((pane) => !pane.webglAddon);
    if (!contender) return;
    const eligible = [newer, contender].every((pane) => pane.isPaneVisible() && pane.canUseWebGLRenderer());
    return eligible ? {older, newer, contender} : undefined;
  }
  function capturePool(owner: Mounted) {
    injected.synchronize(owner);
    return instrumented.read().pool;
  }

  function ownerIds(included: (pane: Mounted) => boolean) {
    return mounted.flatMap((pane) => (included(pane) ? [pane.props.uid] : []));
  }

  const participants = eligibleParticipants();
  if (!participants) return;
  const {older, newer, contender} = participants;

  // A pending contender may wait for a free slot without invoking ensure. Capture
  // from a currently attached owner so inspection does not depend on that retry.
  const pool = capturePool(newer);
  if (!pool) return;

  const passive = instrumented.observePassiveRetry(contender, pool);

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

/** Example: an observed passive retry must not own an attached renderer or slot. */
export function verifyPassiveRetry(passive: PassiveRetry) {
  if (!passive.attempted) return;
  assert.deepEqual(
    {attached: passive.attached, member: passive.member},
    {attached: false, member: false},
    'Passive retry claimed a slot while capacity was full'
  );
}

function poolCaptureUid(mounted: Mounted[]) {
  return mounted.filter((pane) => pane.webglAddon)[1]?.props.uid ?? null;
}

/** Example: run the live challenge and restore instrumentation even if the wait fails. */
export async function runRecencyChallenge(page: Page, timeoutMs: number) {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    const uid = await mounted.evaluate(poolCaptureUid);
    if (!uid) throw new Error('Expected a second active WebGL owner');
    const instrumented = await mounted.evaluateHandle<
      ReturnType<typeof installPaneInstrumentation>,
      PaneInstrumentationOptions
    >(installPaneInstrumentation, {request: {kind: 'capture-pool', uid}});
    try {
      let result: Recency | undefined;
      await waitForCondition(
        async () => {
          result = await mounted.evaluate(forceRecencyChallenge, instrumented);
          return Boolean(result);
        },
        timeoutMs,
        'No eligible recency challenge for pool pressure'
      );
      assert.ok(result);
      return result;
    } finally {
      await instrumented.evaluate((ports) => ports.stop());
      await instrumented.dispose();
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
