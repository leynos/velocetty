/**
 * @file Target one mounted pane during initial selection or deliberate context loss.
 * context-pool.ts supplies the pinned owner and uses these commands once per transition.
 * pool-mounted.ts scopes access to the requested terminal so that changing focus or
 * reselecting another pane cannot conceal lost output.
 */
import type {JSHandle, Page} from 'playwright';
import {installPoolCapture, type RendererRequestPorts} from './pool-instrumentation';
import {withDescriptorPatcher} from './pool-descriptor-patch';
import {
  readMounted,
  withMounted,
  type Mounted,
  type Pool,
  type SelectionTarget,
  type MountedTarget
} from './pool-mounted';

/** Example: selectRecord(page, {uid, length: 6}) selects the six ASCII cells of P123-1. */
export function selectRecord(page: Page, target: SelectionTarget) {
  return withMounted(page, selectMountedRecord, target);
}

/** Example: a wrapped P123-1 still needs the same six cells after a resize. */
export function selectMountedRecord(mounted: Pick<Mounted, 'props' | 'term'>[], target: MountedTarget) {
  const {uid, length = 0} = target;
  if (!uid || length <= 0) throw new Error('Missing selection target');
  const pane = mounted.find((item) => item.props.uid === uid);
  if (!pane) throw new Error(`Pane not found: ${uid}`);
  // Every fixture character occupies one cell. Use the pinned owner length
  // rather than deriving fresh expectations from the post-fit buffer.
  pane.term.select(0, 0, length);
  return pane.term.getSelection();
}

/** Example: loseContext(page, uid) simulates supported browser context loss. */
export function loseContext(page: Page, uid: string) {
  return withMounted(
    page,
    (mounted, wanted) => {
      const pane = mounted.find((item) => item.props.uid === wanted.uid);
      const gl = pane?.webglAddon?._renderer?._gl;
      if (!(gl instanceof WebGL2RenderingContext)) throw new Error('No live WebGL2 context');
      const extension = gl.getExtension('WEBGL_lose_context');
      if (!extension) throw new Error('WEBGL_lose_context is unavailable');
      extension.loseContext();
    },
    {uid}
  );
}

/**
 * Explicitly synchronize one visible owner and retain the shared pool handle.
 *
 * A missing renderer returns a one-element `null` result for a fallback run.
 * The capture seam is stopped before this command returns, even when visibility
 * synchronization fails.
 *
 * Example: `synchronizeOwnerAndReadPoolHandle(page)` returns the pool observed
 * through a live owner, or `[null]` when no WebGL owner exists.
 */
export async function synchronizeOwnerAndReadPoolHandle(page: Page): Promise<JSHandle<(Pool | null)[]>> {
  const mounted = await page.evaluateHandle(readMounted);
  try {
    const ownerUid = await mounted.evaluate((items) => items.find((item) => item.webglAddon)?.props.uid ?? null);
    if (!ownerUid) return await mounted.evaluateHandle((): (Pool | null)[] => [null]);
    return await withDescriptorPatcher(page, async (patch) => {
      const instrumentation = await mounted.evaluateHandle(installPoolCapture, {uid: ownerUid, patch});
      try {
        return await mounted.evaluateHandle(synchronizeOwnerAndReadPool, instrumentation);
      } finally {
        try {
          await instrumentation.evaluate((state) => state.stop());
        } finally {
          await instrumentation.dispose();
        }
      }
    });
  } finally {
    await mounted.dispose();
  }
}

/** Synchronize an eligible owner to intercept the module-scoped pool argument. */
export function synchronizeOwnerAndReadPool(
  mounted: Mounted[],
  instrumentation?: {uid: string; ports: RendererRequestPorts}
): (Pool | null)[] {
  const owner = mounted.find((item) => item.webglAddon);
  if (!owner) return [null];
  if (!instrumentation || instrumentation.uid !== owner.props.uid) throw new Error('Missing pool-capture port');
  return [instrumentation.ports.synchronizeOwnerAndReadPool(owner)];
}
