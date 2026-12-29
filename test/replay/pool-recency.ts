/**
 * @file Distinguish recency-based eviction from insertion order under an explicit request.
 * context-pool.ts passes owners from pool-mounted.ts to the challenge. Refreshing
 * the older owner before admitting the contender gives the two policies distinct
 * victims. Compare both attached add-ons and actual pool membership.
 */
import assert from 'node:assert/strict';
import type {Mounted, Pool} from './pool-mounted';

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

/** For example, refreshing A after inserting B must evict B when C requests a slot. */
export function challengeRecency(mounted: Owner[]): Promise<Recency> {
  const owners = mounted.filter((pane) => pane.webglAddon);
  if (owners.length !== 2) throw new Error('Expected two owners');
  const [older, newer] = owners;
  const candidate = mounted.find((pane) => !pane.webglAddon);
  if (!candidate) throw new Error('Expected a retry candidate');
  const retry = candidate;
  const acquire = retry.ensureWebGLRenderer;
  const retryWhenAvailable = retry.retryWebGLRenderer;
  const previousRetry = Object.getOwnPropertyDescriptor(retry, 'retryWebGLRenderer');
  const previous = Object.getOwnPropertyDescriptor(retry, 'ensureWebGLRenderer');
  function restore() {
    if (previousRetry) Object.defineProperty(retry, 'retryWebGLRenderer', previousRetry);
    else Reflect.deleteProperty(retry, 'retryWebGLRenderer');
    if (previous) Object.defineProperty(retry, 'ensureWebGLRenderer', previous);
    else Reflect.deleteProperty(retry, 'ensureWebGLRenderer');
  }
  // Keep normal cooldown and visibility checks. Run all four operations in
  // the same renderer turn only when the contender actually qualifies.
  function pressure(pool: Pool) {
    newer.detachWebGLRenderer();
    const released = !pool.has(newer.props.uid);
    newer.syncRendererForVisibility();
    const reinserted = pool.has(newer.props.uid);
    older.syncRendererForVisibility();
    acquire.call(retry, pool, 'request');
    const ids = mounted.map((pane) => pane.props.uid);
    const attached = mounted.filter((pane) => pane.webglAddon);
    return {
      refreshed: older.props.uid,
      newest: newer.props.uid,
      contender: retry.props.uid,
      released,
      reinserted,
      members: ids.filter((uid) => pool.has(uid)),
      attached: attached.map((pane) => pane.props.uid)
    };
  }
  let timeout: ReturnType<typeof setTimeout>;
  const challenge = new Promise<Recency>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('No eligible retry for recency pressure')), 5000);
    // Newer renderers wait for capacity before entering the acquisition method.
    function observe(pool: Pool, attempt?: () => void) {
      try {
        restore();
        let passive: Recency['passive'];
        if (attempt) {
          attempt();
          passive = {attached: Boolean(retry.webglAddon), member: pool.has(retry.props.uid)};
        }
        resolve({...pressure(pool), passive});
      } catch (error) {
        reject(error);
      }
    }
    retry.ensureWebGLRenderer = (pool, intent) =>
      observe(pool, intent === 'retry' ? () => acquire.call(retry, pool, intent) : undefined);
    if (retryWhenAvailable)
      retry.retryWebGLRenderer = (pool) => observe(pool, () => retryWhenAvailable.call(retry, pool));
    // A pane already waiting for capacity has no outstanding timer.
    retry.syncRendererForVisibility();
  });
  return challenge.finally(() => {
    clearTimeout(timeout);
    restore();
  });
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
