/**
 * @file Target one mounted pane during initial selection or deliberate context loss.
 * context-pool.ts supplies the pinned owner and uses these commands once per transition.
 * pool-mounted.ts scopes access to the requested terminal so that changing focus or
 * reselecting another pane cannot conceal lost output.
 */
import type {Page} from 'playwright';
import {withMounted, type Mounted, type SelectionTarget, type MountedTarget} from './pool-mounted';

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
