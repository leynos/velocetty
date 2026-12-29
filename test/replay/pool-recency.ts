/**
 * @file Distinguish recency-based eviction from insertion order under an explicit request.
 * context-pool.ts passes owners from pool-mounted.ts to the challenge. Refreshing
 * the older owner before admitting the contender gives the two policies distinct
 * victims. Compare both attached add-ons and actual pool membership.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {readMounted, type Mounted, type Pool} from './pool-mounted';
import {waitForCondition} from '../e2e/terminal-restore-probe';

type Owner = Pick<
  Mounted,
  | 'props'
  | 'retryWebGLRenderer'
  | 'webglAddon'
  | 'ensureWebGLRenderer'
  | 'syncRendererForVisibility'
  | 'detachWebGLRenderer'
>;
export type Recency = {
  refreshed: string;
  newest: string;
  contender: string;
  released: boolean;
  reinserted: boolean;
  passive?: {attached: boolean; member: boolean};
  members: string[];
  attached: string[];
};

type Attempt = {pool: Pool; passive?: Recency['passive']};

/**
 * Run the visibility decision through a temporary receiver. The live instance
 * keeps its own methods and any pending browser callbacks. For example, a
 * capacity wait records pool membership before the explicit eviction request.
 */
export function prepareRecency(mounted: Owner[]) {
  function observeVisibility(retry: Owner) {
    let attempt: Attempt | undefined;
    const observe = (pool: Pool, passive?: () => void) => {
      if (!passive) {
        attempt ??= {pool};
        return;
      }
      passive();
      attempt = {pool, passive: {attached: Boolean(retry.webglAddon), member: pool.has(retry.props.uid)}};
    };
    const receiver = new Proxy(retry, {
      get(target, key: keyof Owner) {
        if (key === 'retryWebGLRenderer' && target.retryWebGLRenderer) {
          return (pool: Pool) => observe(pool, () => target.retryWebGLRenderer?.(pool));
        }
        if (key === 'ensureWebGLRenderer') {
          return (pool: Pool, intent?: 'retry' | 'request') =>
            observe(pool, intent === 'retry' ? () => target.ensureWebGLRenderer(pool, intent) : undefined);
        }
        return target[key];
      }
    });
    retry.syncRendererForVisibility.call(receiver);
    return attempt;
  }
  return {mounted, observeVisibility};
}

/** Example: refresh A after inserting B, then request C and compare both sources of ownership. */
export function applyPressure(select: ReturnType<typeof prepareRecency>) {
  // Legacy builds can swap owners between Playwright calls. Select all panes
  // in the renderer turn that applies pressure.
  const {mounted, observeVisibility} = select;
  const owners = mounted.filter((pane) => pane.webglAddon);
  if (owners.length !== 2) throw new Error('Expected two owners');
  const [older, newer] = owners;
  const retry = mounted.find((pane) => !pane.webglAddon);
  if (!retry) throw new Error('Expected a retry candidate');
  const attempt = observeVisibility(retry);
  if (!attempt) return;
  const {pool, passive} = attempt;
  newer.detachWebGLRenderer();
  const released = !pool.has(newer.props.uid);
  newer.syncRendererForVisibility();
  const reinserted = pool.has(newer.props.uid);
  older.syncRendererForVisibility();
  retry.ensureWebGLRenderer(pool, 'request');
  return {
    refreshed: older.props.uid,
    newest: newer.props.uid,
    contender: retry.props.uid,
    released,
    reinserted,
    passive,
    members: mounted.filter((pane) => pool.has(pane.props.uid)).map((pane) => pane.props.uid),
    attached: mounted.filter((pane) => pane.webglAddon).map((pane) => pane.props.uid)
  };
}

/** Example: wait up to timeoutMs for a live contender to pass the renderer's eligibility checks. */
export async function probeRecency(page: Page, timeoutMs: number) {
  const panes = await page.evaluateHandle(readMounted);
  try {
    const probe = await panes.evaluateHandle(prepareRecency);
    try {
      let result: Recency | undefined;
      await waitForCondition(
        async () => {
          result = await probe.evaluate(applyPressure);
          return Boolean(result);
        },
        timeoutMs,
        'No eligible retry for recency pressure'
      );
      assert.ok(result);
      return result;
    } finally {
      await probe.dispose();
    }
  } finally {
    await panes.dispose();
  }
}

/** For example, FIFO would drop the refreshed owner and leave the newest insertion in the pool. */
export function verifyRecency(result: Recency) {
  if (result.passive) {
    assert.deepEqual(result.passive, {attached: false, member: false}, 'Passive retry evicted an owner');
  }
  assert.ok(result.released, 'Could not release newer owner');
  assert.ok(result.reinserted, 'Could not reinsert newer owner');
  const expected = [result.refreshed, result.contender].toSorted();
  assert.equal(new Set([...expected, result.newest]).size, 3, 'Expected three distinct pane owners');
  assert.deepEqual(result.members.toSorted(), expected, 'Wrong eviction after a recency change');
  assert.deepEqual(result.attached.toSorted(), expected, 'Mounted renderers disagree with pool membership');
}
