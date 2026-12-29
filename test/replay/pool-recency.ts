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
  'props' | 'webglAddon' | 'ensureWebGLRenderer' | 'syncRendererForVisibility' | 'detachWebGLRenderer'
>;
export type Recency = {
  refreshed: string;
  newest: string;
  contender: string;
  released: boolean;
  reinserted: boolean;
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
  const previous = Object.getOwnPropertyDescriptor(retry, 'ensureWebGLRenderer');
  function restore() {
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
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      restore();
      reject(new Error('No eligible retry for recency pressure'));
    }, 5000);
    retry.ensureWebGLRenderer = (pool, intent) => {
      clearTimeout(timeout);
      restore();
      try {
        if (intent === 'retry') {
          acquire.call(retry, pool, intent);
          if (retry.webglAddon || pool.has(retry.props.uid)) throw new Error('Passive retry evicted an owner');
        }
        resolve(pressure(pool));
      } catch (error) {
        reject(error);
      }
    };
    // A pane already waiting for capacity has no outstanding timer.
    try {
      retry.syncRendererForVisibility();
    } catch (error) {
      clearTimeout(timeout);
      restore();
      reject(error);
    }
  });
}

/** For example, FIFO would drop the refreshed owner and leave the newest insertion in the pool. */
export function verifyRecency(result: Recency) {
  assert.ok(result.released, 'Could not release newer owner');
  assert.ok(result.reinserted, 'Could not reinsert newer owner');
  const expected = [result.refreshed, result.contender].toSorted();
  assert.equal(new Set([...expected, result.newest]).size, 3, 'Expected three distinct pane owners');
  assert.deepEqual(result.members.toSorted(), expected, 'Wrong eviction after a recency change');
  assert.deepEqual(result.attached.toSorted(), expected, 'Mounted renderers disagree with pool membership');
}
