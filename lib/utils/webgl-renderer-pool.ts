/** @file Coordinate WebGL slot transfers and recovery across mounted Term instances. */
import {WebGLContextPool} from './webgl-context-pool';

const DEFAULT_WEBGL_MAX_CONTEXTS = 16;
type WebGLPoolSlot = Readonly<{paneId: string}>;
type RetryLogFields = Readonly<{paneId: string; size?: number; maxContexts?: number; reason?: 'release' | 'clear'}>;
type Logger = Readonly<{info: (operation: string, fields: RetryLogFields) => void; warn: (message: string) => void}>;
const defaultLogger: Logger = {
  info: (operation, fields) => console.info(operation, fields),
  warn: (message) => console.warn(message)
};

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

const resolveWebGLMaxContexts = (value: number) =>
  Number.isInteger(value) && value > 0 ? value : DEFAULT_WEBGL_MAX_CONTEXTS;

/** Owns one pool, its waiters and eviction callbacks for a renderer lifetime. */
export class WebGLRendererPoolCoordinator {
  #pool: WebGLContextPool<WebGLPoolSlot>;
  #hasAppliedConfiguration = false;
  readonly #waiting: WebGLCapacityWaitQueue;
  readonly #releaseHandlers = new Map<string, () => void>();
  readonly #logger: Logger;

  constructor(
    maxContexts = DEFAULT_WEBGL_MAX_CONTEXTS,
    waiting = new WebGLCapacityWaitQueue(),
    logger = defaultLogger
  ) {
    this.#pool = new WebGLContextPool<WebGLPoolSlot>({maxContexts: resolveWebGLMaxContexts(maxContexts)});
    this.#waiting = waiting;
    this.#logger = logger;
  }

  get pool() {
    return this.#pool;
  }

  /** Example: changing a one-slot pool to two slots wakes its pending panes. */
  reconfigure(maxContexts: number) {
    const resolved = resolveWebGLMaxContexts(maxContexts);
    const shouldWarn = this.#hasAppliedConfiguration || this.#pool.size > 0;
    this.#hasAppliedConfiguration = true;
    if (this.#pool.maxContexts === resolved) return this.#pool;
    if (shouldWarn) {
      this.#logger.warn(
        'Changing `webGLRendererMaxContexts` at runtime recreates the shared pool and re-syncs active terminals. ' +
          `Applying ${resolved}.`
      );
    }
    const previous = this.#pool;
    this.#pool = new WebGLContextPool<WebGLPoolSlot>({maxContexts: resolved});
    previous.clear();
    this.#wake('clear');
    for (const releaseHandler of this.#releaseHandlers.values()) releaseHandler();
    return this.#pool;
  }

  /** Example: closing a pane cancels its wait and wakes peers if it owned a slot. */
  release(uid: string) {
    this.#releaseHandlers.delete(uid);
    this.#waiting.cancel(uid);
    if (this.#pool.release(uid)) this.#wake('release');
  }

  /** Example: a passive retry waits without evicting the current owner. */
  wait(pool: WebGLContextPool<WebGLPoolSlot>, uid: string, schedule: () => void) {
    const isNewWait = this.#waiting.wait({paneId: uid, schedule});
    if (isNewWait)
      this.#logger.info('webgl-retry-deferred', {paneId: uid, size: pool.size, maxContexts: pool.maxContexts});
    return isNewWait;
  }

  /** Example: an explicit request transfers the LRU slot to a visible pane. */
  acquire(pool: WebGLContextPool<WebGLPoolSlot>, uid: string, onEvicted: () => void) {
    this.#waiting.cancel(uid);
    pool.acquire(
      uid,
      () => ({paneId: uid}),
      (_context, paneId) => this.#releaseHandlers.get(paneId)?.()
    );
    this.#releaseHandlers.set(uid, onEvicted);
  }

  #wake(reason: 'release' | 'clear') {
    for (const paneId of this.#waiting.wakeAll()) this.#logger.info('webgl-retry-woken', {paneId, reason});
  }
}

// The composition root shares one coordinator across mounted Term instances.
const sharedCoordinator = new WebGLRendererPoolCoordinator();

/** Example: reading the shared pool never changes capacity or wakes a pane. */
export const getWebGLContextPool = () => sharedCoordinator.pool;
/** Example: a changed config explicitly rebuilds the pool and wakes waiters. */
export const reconfigureWebGLContextPool = (maxContexts: number) => sharedCoordinator.reconfigure(maxContexts);
/** Example: Term holds this coordinator for its mounted lifetime. */
export const getWebGLPoolCoordinator = () => sharedCoordinator;

/** Example: releasing an unmounted pane also cancels its outstanding capacity wait. */
export function releaseWebGLSlot(uid: string, coordinator: WebGLRendererPoolCoordinator = sharedCoordinator) {
  coordinator.release(uid);
}

/** Example: a timed retry waits for a free slot without evicting another pane. */
export function waitForWebGLSlot({
  pool,
  uid,
  schedule,
  coordinator = sharedCoordinator
}: Readonly<{
  pool: WebGLContextPool<WebGLPoolSlot>;
  uid: string;
  schedule: () => void;
  coordinator?: WebGLRendererPoolCoordinator;
}>) {
  return coordinator.wait(pool, uid, schedule);
}

/** Example: acquireWebGLSlot transfers the LRU slot for an explicit request. */
export function acquireWebGLSlot(
  pool: WebGLContextPool<WebGLPoolSlot>,
  uid: string,
  onEvicted: () => void,
  coordinator: WebGLRendererPoolCoordinator = sharedCoordinator
) {
  coordinator.acquire(pool, uid, onEvicted);
}
