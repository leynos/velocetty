/** @file Coordinate WebGL slot transfers and recovery across mounted Term instances. */
import {WebGLContextPool} from './webgl-context-pool';

const DEFAULT_WEBGL_MAX_CONTEXTS = 16;
// Pool entries are logical slot tokens, not reusable WebGL context objects.
type WebGLPoolSlot = Readonly<{paneId: string}>;

// These module-level singletons coordinate WebGL ownership across all Term instances.
// The pool is created on first access and intentionally lives for the renderer lifetime.
let sharedWebGLContextPool: WebGLContextPool<WebGLPoolSlot> | null = null;
const webGLPoolReleaseHandlers = new Map<string, () => void>();

/** Keep UI retry scheduling separate from pool capacity and recency. */
export class WebGLCapacityWaitQueue {
  readonly #waiting = new Map<string, () => void>();

  /** Example: two waits for pane-a retain one callback and count as one wait. */
  wait({paneId, schedule}: Readonly<{paneId: string; schedule: () => void}>) {
    if (this.#waiting.has(paneId)) return false;
    this.#waiting.set(paneId, schedule);
    return true;
  }

  /** Example: closing pane-a removes its pending callback. */
  cancel(paneId: string) {
    this.#waiting.delete(paneId);
  }

  /** Example: a released slot asks all waiting panes to recheck capacity. */
  wakeAll() {
    const pending = [...this.#waiting];
    this.#waiting.clear();
    for (const [, schedule] of pending) schedule();
    return pending.map(([paneId]) => paneId);
  }
}

const capacityWaits = new WebGLCapacityWaitQueue();

function wakeWaitingPanes(reason: 'release' | 'clear') {
  for (const paneId of capacityWaits.wakeAll()) {
    console.info('webgl-retry-woken', {paneId, reason});
  }
}

const resolveWebGLMaxContexts = (value: number) => {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_WEBGL_MAX_CONTEXTS;
};

/** Example: getWebGLContextPool(2) shares two logical slots across mounted panes. */
export const getWebGLContextPool = (maxContexts: number) => {
  const resolvedMaxContexts = resolveWebGLMaxContexts(maxContexts);

  if (!sharedWebGLContextPool) {
    sharedWebGLContextPool = new WebGLContextPool<WebGLPoolSlot>({maxContexts: resolvedMaxContexts});
    return sharedWebGLContextPool;
  }

  if (sharedWebGLContextPool.maxContexts !== resolvedMaxContexts) {
    console.warn(
      'Changing `webGLRendererMaxContexts` at runtime recreates the shared pool and re-syncs active terminals. ' +
        `Applying ${resolvedMaxContexts}.`
    );

    const previous = sharedWebGLContextPool;
    sharedWebGLContextPool = new WebGLContextPool<WebGLPoolSlot>({maxContexts: resolvedMaxContexts});
    previous.clear();
    wakeWaitingPanes('clear');

    for (const releaseHandler of webGLPoolReleaseHandlers.values()) {
      releaseHandler();
    }
  }

  return sharedWebGLContextPool;
};

/** Example: releasing an unmounted pane also cancels its outstanding capacity wait. */
export function releaseWebGLSlot(uid: string) {
  webGLPoolReleaseHandlers.delete(uid);
  capacityWaits.cancel(uid);
  if (sharedWebGLContextPool?.release(uid)) wakeWaitingPanes('release');
}

/** Example: a timed retry waits for a free slot without evicting another pane. */
export function waitForWebGLSlot({
  pool,
  uid,
  schedule
}: Readonly<{pool: WebGLContextPool<WebGLPoolSlot>; uid: string; schedule: () => void}>) {
  const isNewWait = capacityWaits.wait({paneId: uid, schedule});
  if (isNewWait) console.info('webgl-retry-deferred', {paneId: uid, size: pool.size, maxContexts: pool.maxContexts});
  return isNewWait;
}

/** Example: acquireWebGLSlot(pool, uid, onEvicted) transfers the LRU slot for an explicit request. */
export function acquireWebGLSlot(pool: WebGLContextPool<WebGLPoolSlot>, uid: string, onEvicted: () => void) {
  capacityWaits.cancel(uid);
  pool.acquire(
    uid,
    () => ({paneId: uid}),
    (_context, paneId) => webGLPoolReleaseHandlers.get(paneId)?.()
  );
  webGLPoolReleaseHandlers.set(uid, onEvicted);
}
