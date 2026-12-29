/**
 * @file Capture the shared renderer pool through one mounted pane.
 *
 * Synchronization is an explicit command because visibility can change renderer
 * state. Call `synchronizeOwnerAndReadPool` only when the replay needs the pool;
 * ordinary pane observations remain read-only in `pool-probe.ts`.
 */
import type {Mounted, Pool} from './pool-mounted';
import type {DescriptorPatcher} from './pool-descriptor-patch';

export type RendererRequestPorts = {
  synchronizeOwnerAndReadPool: (owner: Mounted) => Pool | null;
  requestAcquisition: (owner: Mounted, pool: Pool) => void;
  detach: (owner: Mounted) => void;
  synchronize: (owner: Mounted) => void;
};

export type PoolCapture = ReturnType<typeof installPoolCapture>;
type PoolCaptureState = {pool: Pool | null};

/** Example: capture the pool from visible owner A before challenging its LRU order. */
export function installPoolCapture(mounted: Mounted[], {uid, patch}: {uid: string; patch: DescriptorPatcher}) {
  const target = mounted.find((candidate) => candidate.props.uid === uid);
  if (!target) throw new Error('Missing pane for pool capture');
  const pane = target;

  const state: PoolCaptureState = {pool: null};
  const ensure = pane.ensureWebGLRenderer;
  let active = true;

  const restore = patch(pane, 'ensureWebGLRenderer', (pool) => {
    state.pool = pool;
  });

  function synchronizeOwnerAndReadPool(owner: Mounted): Pool | null {
    if (owner.props.uid !== pane.props.uid) throw new Error('Pool capture is installed for another owner');
    if (!owner.isPaneVisible()) throw new Error('Cannot synchronize a hidden owner');
    owner.syncRendererForVisibility();
    return state.pool;
  }

  function requestAcquisition(owner: Mounted, pool: Pool) {
    if (owner.props.uid === pane.props.uid) ensure.call(owner, pool, 'request');
    else owner.ensureWebGLRenderer(pool, 'request');
  }

  // Restore path: pool-commands.ts invokes stop() from its nested finally.
  // Coverage: pool-lifecycle.test.ts checks restoration after a sync failure.
  function stop() {
    if (!active) return;
    active = false;
    restore();
  }

  const ports: RendererRequestPorts = {
    synchronizeOwnerAndReadPool,
    requestAcquisition,
    detach(owner) {
      owner.detachWebGLRenderer();
    },
    synchronize(owner) {
      owner.syncRendererForVisibility();
    }
  };

  return {uid: pane.props.uid, ports, read: () => ({...state}), stop};
}
