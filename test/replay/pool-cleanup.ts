/**
 * @file Inspect retained resources after a pane disappears from the DOM.
 * context-pool.ts closes the pane while this module retains the component and pool
 * from pool-mounted.ts. Compare slots, add-ons and canvas attachment independently.
 * Use pool-retry.ts to check cancellation when the closing pane has a pending retry.
 */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {watchUnmount, traceClose, removedDuringUnmount} from './pool-retry';
import {readMounted, type Mounted, type Pool} from './pool-mounted';

/**
 * Synchronize an eligible owner to intercept the module-scoped pool argument.
 * For example, refuse a hidden owner before visibility sync detaches its add-on.
 * A cooling owner could detach and schedule a retry. Other policy refusals can
 * still switch to fallback, in which case no pool is observed and the run fails.
 */
export function syncPoolForClosing(mounted: Mounted[]) {
  const owner = mounted.find((item) => item.webglAddon);
  if (!owner) return [null];
  if (!owner.isPaneVisible()) throw new Error('Cannot synchronize a hidden owner');
  if (owner.webglFailureCount !== 0) throw new Error('Cannot synchronize an owner in cooldown');
  const found: Pool[] = [];
  const previous = Object.getOwnPropertyDescriptor(owner, 'ensureWebGLRenderer');
  try {
    owner.ensureWebGLRenderer = (pool) => {
      found.push(pool);
    };
    owner.syncRendererForVisibility();
  } finally {
    Reflect.deleteProperty(owner, 'ensureWebGLRenderer');
    if (previous) Object.defineProperty(owner, 'ensureWebGLRenderer', previous);
  }
  return found;
}

/** For example, retain the old WebGL canvas even if unmount nulls the add-on. */
export function retainClosing(mounted: Mounted[], {uid, pools}: {uid: string; pools: (Pool | null)[]}) {
  if (pools.length !== 1) throw new Error('No observable live context pool');
  const [pool] = pools;
  const pane = mounted.find((item) => item.props.uid === uid);
  if (!pane) throw new Error('Closing pane disappeared before inspection');
  const gl = pane.webglAddon?._renderer?._gl;
  return {uid, pane, pool, gl, owned: pool ? pool.has(uid) : null, hadRetry: pane.webglRetryTimer !== null};
}

/** Example: a canvas still parented to the disconnected terminal has not been disposed. */
export function inspectReleased({uid, pane, pool, gl, owned, hadRetry}: ReturnType<typeof retainClosing>) {
  const canvas = gl?.canvas;
  return {
    uid,
    owned,
    hadRetry,
    hadContext: Boolean(gl),
    retainedSlot: pool ? pool.has(uid) : null,
    retainedAddon: Boolean(pane.webglAddon || pane.canvasAddon),
    retryPending: pane.webglRetryTimer !== null,
    canvasAttached: canvas && 'parentElement' in canvas ? canvas.parentElement !== null : false,
    contextLost: gl ? gl.isContextLost() : null
  };
}

type Cancellation = {pendingAtUnmount: boolean; cancelledAtUnmount: boolean};
export type Cleanup = ReturnType<typeof inspectReleased> & {cancellation?: Cancellation};

/** Example: a timer that fires between keyboard input and unmount cannot pass as cancelled. */
export function verifyPendingClose(state: Cleanup) {
  assert.ok(state.hadRetry, 'Missing pending retry before close');
  assert.ok(state.cancellation?.pendingAtUnmount, 'Retry expired before unmount');
  assert.ok(state.cancellation.cancelledAtUnmount, 'Unmount did not cancel the pending retry');
  verifyCleanup(state, true);
}

/** Example: a removed pane with a pending retry is a leak even if occupancy is correct. */
export function verifyCleanup(state: Cleanup, webgl: boolean) {
  if (webgl) assert.equal(state.owned, state.hadContext, 'Missing or inconsistent pool ownership before close');
  assert.equal(state.retainedSlot, webgl ? false : null, 'Closed pane retained a pool entry');
  assert.equal(state.retainedAddon, false, 'Closed pane retained a renderer');
  assert.equal(state.canvasAttached, false, 'Closed pane retained a WebGL canvas');
  assert.equal(state.retryPending, false, 'Closed pane retained a retry timer');
}

/** For example, hold the closing split through the keyboard action, then release all browser handles. */
export async function closeAndInspectPane(
  page: Page,
  uid: string,
  close: () => Promise<void>,
  pending = false
): Promise<Cleanup> {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    const pools = await mounted.evaluateHandle(syncPoolForClosing);
    try {
      const inspect = await mounted.evaluateHandle(retainClosing, {uid, pools});
      try {
        if (!pending) {
          await close();
          return await inspect.evaluate(inspectReleased);
        }
        const watcher = await inspect.evaluateHandle(watchUnmount);
        try {
          const events = await traceClose(page, close);
          const {timer, pendingAtUnmount} = await watcher.evaluate((state) => state.evidence);
          const cancellation = {pendingAtUnmount, cancelledAtUnmount: removedDuringUnmount(events, timer)};
          return {...(await inspect.evaluate(inspectReleased)), cancellation};
        } finally {
          await watcher.evaluate((state) => state.stop()).finally(() => watcher.dispose());
        }
      } finally {
        await inspect.dispose();
      }
    } finally {
      await pools.dispose();
    }
  } finally {
    await mounted.dispose();
  }
}
