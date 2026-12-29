/**
 * @file Inspect retained resources after a pane disappears from the DOM.
 * context-pool.ts closes the pane while this module retains the component and pool
 * from pool-mounted.ts. Compare slots, add-ons and canvas attachment independently.
 * Use pool-retry.ts to check cancellation when the closing pane has a pending retry.
 */
import assert from 'node:assert/strict';
import type {JSHandle, Page} from 'playwright';
import {traceClose, removedDuringUnmount} from './pool-retry';
import {readMounted, type Mounted, type Pool} from './pool-mounted';
import {
  installPaneInstrumentation,
  type PaneInstrumentationOptions,
  type RendererRequestPorts
} from './pool-instrumentation';

/**
 * Synchronize an eligible owner to intercept the module-scoped pool argument.
 * For example, refuse a hidden owner before visibility sync detaches its add-on.
 * A cooling owner could detach and schedule a retry. Other policy refusals can
 * still switch to fallback, in which case no pool is observed and the run fails.
 */
export function synchronizeOwnerAndCapturePool(
  mounted: Mounted[],
  instrumentation?: {uid: string; ports: RendererRequestPorts}
) {
  const owner = mounted.find((item) => item.webglAddon);
  if (!owner) return [null];
  if (!instrumentation || instrumentation.uid !== owner.props.uid) throw new Error('Missing pool-capture port');
  return [instrumentation.ports.requestRetry(owner)];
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
type RetainedCloseRequest = {
  page: Page;
  mounted: JSHandle<Mounted[]>;
  close: () => Promise<void>;
  pending: boolean;
  inspect: JSHandle<ReturnType<typeof retainClosing>>;
};
type InspectRetainedPaneRequest = {
  page: Page;
  mounted: JSHandle<Mounted[]>;
  uid: string;
  close: () => Promise<void>;
  pending: boolean;
  pools: JSHandle<(Pool | null)[]>;
};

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

async function capturePoolHandle(mounted: JSHandle<Mounted[]>) {
  const ownerUid = await mounted.evaluate((items) => items.find((item) => item.webglAddon)?.props.uid ?? null);
  if (!ownerUid) return mounted.evaluateHandle((): (Pool | null)[] => [null]);
  const instrumentation = await mounted.evaluateHandle<
    ReturnType<typeof installPaneInstrumentation>,
    PaneInstrumentationOptions
  >(installPaneInstrumentation, {request: {kind: 'capture-pool', uid: ownerUid}});
  try {
    return await mounted.evaluateHandle(synchronizeOwnerAndCapturePool, instrumentation);
  } finally {
    await instrumentation.evaluate((state) => state.stop());
    await instrumentation.dispose();
  }
}

async function closeAndInspectRetainedPane({page, mounted, close, pending, inspect}: RetainedCloseRequest) {
  if (!pending) {
    await close();
    return inspect.evaluate(inspectReleased);
  }

  const watcher = await mounted.evaluateHandle<
    ReturnType<typeof installPaneInstrumentation>,
    PaneInstrumentationOptions
  >(installPaneInstrumentation, {request: {kind: 'unmount', uid: await inspect.evaluate((state) => state.uid)}});
  try {
    const events = await traceClose(page, close);
    const {timer, pendingAtUnmount} = await watcher.evaluate((state) => state.read());
    if (timer === null) throw new Error('No pending retry before close');
    const cancellation = {pendingAtUnmount, cancelledAtUnmount: removedDuringUnmount(events, timer)};
    return {...(await inspect.evaluate(inspectReleased)), cancellation};
  } finally {
    await watcher.evaluate((state) => state.stop()).finally(() => watcher.dispose());
  }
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
    const pools = await capturePoolHandle(mounted);
    try {
      return await inspectRetainedPane({page, mounted, uid, close, pending, pools});
    } finally {
      await pools.dispose();
    }
  } finally {
    await mounted.dispose();
  }
}

async function inspectRetainedPane({page, mounted, uid, close, pending, pools}: InspectRetainedPaneRequest) {
  const inspect = await mounted.evaluateHandle(retainClosing, {uid, pools});
  try {
    return await closeAndInspectRetainedPane({page, mounted, close, pending, inspect});
  } finally {
    await inspect.dispose();
  }
}
