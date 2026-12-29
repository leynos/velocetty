/** @file Keep a temporary reference across unmount to inspect resources independently of the DOM query. */
import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {readMounted, type Mounted, type Pool} from './pool-mounted';

// The application keeps its pool in module scope. Intercept the argument
// supplied by the real visibility check without acquiring or touching a slot.
export function readPool(mounted: Mounted[]) {
  const owner = mounted.find((item) => item.webglAddon);
  if (!owner) return null;
  const found: Pool[] = [];
  const previous = Object.getOwnPropertyDescriptor(owner, 'ensureWebGLRenderer');
  try {
    owner.ensureWebGLRenderer = (pool) => {
      found.push(pool);
    };
    owner.syncRendererForVisibility();
  } finally {
    if (previous) Object.defineProperty(owner, 'ensureWebGLRenderer', previous);
    else Reflect.deleteProperty(owner, 'ensureWebGLRenderer');
  }
  if (found.length !== 1) throw new Error('No observable live context pool');
  return found[0];
}

/** For example, retain the old WebGL canvas even if unmount nulls the add-on. */
export function retainClosing(mounted: Mounted[], {uid, pool}: {uid: string; pool: Pool | null}) {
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

export type Cleanup = ReturnType<typeof inspectReleased>;

/** Example: a removed pane with a pending retry is a leak even if occupancy is correct. */
export function verifyCleanup(state: Cleanup, webgl: boolean) {
  if (webgl) assert.equal(state.owned, state.hadContext, 'Missing or inconsistent pool ownership before close');
  assert.equal(state.retainedSlot, webgl ? false : null, 'Closed pane retained a pool entry');
  assert.equal(state.retainedAddon, false, 'Closed pane retained a renderer');
  assert.equal(state.canvasAttached, false, 'Closed pane retained a WebGL canvas');
  assert.equal(state.retryPending, false, 'Closed pane retained a retry timer');
}

/** For example, hold the closing split through the keyboard action, then release all browser handles. */
export async function inspectClose(page: Page, uid: string, close: () => Promise<void>): Promise<Cleanup> {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    const pool = await mounted.evaluateHandle(readPool);
    try {
      const inspect = await mounted.evaluateHandle(retainClosing, {uid, pool});
      try {
        await close();
        return await inspect.evaluate(inspectReleased);
      } finally {
        await inspect.dispose();
      }
    } finally {
      await pool.dispose();
    }
  } finally {
    await mounted.dispose();
  }
}
