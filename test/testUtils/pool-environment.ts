/**
 * @file Build mounted doubles around the real WebGL context pool.
 *
 * `environment` is the shared fixture for the pool lifecycle and property tests.
 * It provides three mounted pane doubles, two live slots, and an optional FIFO
 * mutation for proving that the recency verifier rejects insertion-order policy.
 * The fixture wraps `WebGLContextPool` from `lib/utils/webgl-context-pool.ts` and
 * implements the `Mounted` contract from `test/replay/pool-mounted.ts`.
 */
import {WebGLContextPool} from '../../lib/utils/webgl-context-pool';
import type {Mounted} from '../replay/pool-mounted';

function mountedDouble(value: unknown): Mounted {
  // SAFETY: these tests exercise only the mounted renderer methods and resource fields defined below.
  return value as Mounted;
}

/** Example: environment(true) models the FIFO mutation for the recency regression. */
export function environment(fifo = false) {
  const pool = new WebGLContextPool<Mounted>({maxContexts: 2});
  const create = (uid: string) => {
    const canvas = {parentElement: uid};
    const gl = {canvas, isContextLost: () => false};
    const pane = mountedDouble({
      props: {uid},
      webglRetryTimer: null,
      isPaneVisible: () => true,
      canUseWebGLRenderer: () => true,
      webglFailureCount: 0,
      webglLastFailureAt: 0,
      webglAddon: null,
      syncRendererForVisibility(this: Mounted) {
        if (this.canUseWebGLRenderer()) this.ensureWebGLRenderer(pool);
      },
      detachWebGLRenderer() {
        pool.release(uid);
        pane.webglAddon = null;
      },
      ensureWebGLRenderer() {
        if (fifo && pool.has(uid)) return;
        pool.acquire(
          uid,
          () => pane,
          (victim) => victim.detachWebGLRenderer()
        );
        pane.webglAddon = addon;
      }
    });
    const addon = mountedDouble({webglAddon: {_renderer: {_gl: gl}}}).webglAddon;
    return pane;
  };
  const mounted = ['A', 'B', 'C'].map((uid) => create(uid));
  const [first, second, contender] = mounted;
  first.syncRendererForVisibility();
  second.syncRendererForVisibility();
  return {mounted, pool, first, second, contender};
}
