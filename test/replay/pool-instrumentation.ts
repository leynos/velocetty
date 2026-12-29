/**
 * @file Install and restore the replay harness's one mounted-method instrumentation seam.
 *
 * Browser callbacks and unit tests use this adapter to observe pool capture,
 * first acquisition and unmount cancellation without changing the renderer API.
 * Callers receive explicit retry, acquire, detach and synchronize ports; every
 * temporary wrapper is restored through `stop`, including after a thrown call.
 */
import type {Mounted, Pool} from './pool-mounted';

export type PaneInstrumentationRequest =
  | {kind: 'capture-pool'; uid: string}
  | {kind: 'acquisition'; uid: string}
  | {kind: 'unmount'; uid: string};

export type PaneInstrumentationState = {
  pool: Pool | null;
  acquisition: {uid: string; failedAt: number; acquiredAt: number} | null;
  timer: number | null;
  pendingAtUnmount: boolean;
};

export type PassiveRetry = Readonly<{
  supported: boolean;
  attempted: boolean;
  attached: boolean;
  member: boolean;
  reason: 'observed' | 'no-pending-retry' | 'pool-not-full' | 'retry-policy-unavailable';
}>;

export type RendererRequestPorts = {
  requestRetry: (owner: Mounted) => Pool | null;
  requestAcquisition: (owner: Mounted, pool: Pool) => void;
  detach: (owner: Mounted) => void;
  synchronize: (owner: Mounted) => void;
};

export type PaneInstrumentationOptions = {request: PaneInstrumentationRequest; now?: () => number};

/** Example: install an acquisition watch and always call `stop` after reading it. */
export function installPaneInstrumentation(mounted: Mounted[], options: PaneInstrumentationOptions) {
  const {request, now = Date.now} = options;
  const pane = mounted.find((candidate) => candidate.props.uid === request.uid);
  if (!pane) throw new Error('Missing pane for renderer instrumentation');
  const target = pane;

  const state: PaneInstrumentationState = {pool: null, acquisition: null, timer: null, pendingAtUnmount: false};
  const ensureDescriptor = Object.getOwnPropertyDescriptor(target, 'ensureWebGLRenderer');
  const ensure = target.ensureWebGLRenderer;
  const unmountDescriptor = Object.getOwnPropertyDescriptor(target, 'componentWillUnmount');
  let active = true;

  if (request.kind === 'capture-pool') {
    target.ensureWebGLRenderer = (pool) => {
      state.pool = pool;
    };
  }
  if (request.kind === 'acquisition') {
    const ensure = target.ensureWebGLRenderer;
    target.ensureWebGLRenderer = function (pool, intent) {
      const detached = !target.webglAddon;
      const failedAt = target.webglLastFailureAt;
      const acquiredAt = now();
      ensure.call(this, pool, intent);
      if (detached && target.webglAddon) state.acquisition ??= {uid: target.props.uid, failedAt, acquiredAt};
    };
  }
  if (request.kind === 'unmount') {
    const unmount = target.componentWillUnmount;
    state.timer = target.webglRetryTimer;
    target.componentWillUnmount = function () {
      state.pendingAtUnmount = target.webglRetryTimer === state.timer;
      performance.mark('pool-unmount-start');
      try {
        unmount.call(this);
      } finally {
        performance.mark('pool-unmount-end');
      }
    };
  }

  function restore() {
    if (!active) return;
    active = false;
    const method = request.kind === 'unmount' ? 'componentWillUnmount' : 'ensureWebGLRenderer';
    const descriptor = request.kind === 'unmount' ? unmountDescriptor : ensureDescriptor;
    if (descriptor) Object.defineProperty(target, method, descriptor);
    else Reflect.deleteProperty(target, method);
  }

  function requireRetryInvocation(contender: Mounted) {
    const key = 'retryWebGLRenderer';
    const original = contender.retryWebGLRenderer;
    if (!active || !original) throw new Error('Missing active retry method');
    const descriptor = Object.getOwnPropertyDescriptor(contender, key);
    const observation = {invoked: false};
    contender.retryWebGLRenderer = function (slots) {
      observation.invoked = true;
      return original.call(this, slots);
    };
    try {
      contender.syncRendererForVisibility();
      if (!observation.invoked) throw new Error('Visibility sync did not invoke retry');
    } finally {
      if (descriptor) Object.defineProperty(contender, key, descriptor);
      else Reflect.deleteProperty(contender, key);
    }
  }

  // Playwright serializes this installer into the page, so keep the callback
  // self-contained instead of closing over the module-level unit-test helper.
  function observePassiveRetry(contender: Mounted, pool: Pool): PassiveRetry {
    if (!active) throw new Error('Cannot observe a retry after instrumentation is stopped');
    const attached = Boolean(contender.webglAddon);
    const member = pool.has(contender.props.uid);
    const state = contender.webglRetryState;
    const supported = Boolean(contender.retryWebGLRenderer && state);
    if (!supported || !state)
      return {supported: false, attempted: false, attached, member, reason: 'retry-policy-unavailable'};
    if (!state.pending) return {supported, attempted: false, attached, member, reason: 'no-pending-retry'};
    if (pool.size < pool.maxContexts) return {supported, attempted: false, attached, member, reason: 'pool-not-full'};

    requireRetryInvocation(contender);
    return {
      supported,
      attempted: true,
      attached: Boolean(contender.webglAddon),
      member: pool.has(contender.props.uid),
      reason: 'observed'
    };
  }

  const ports: RendererRequestPorts = {
    requestRetry(owner) {
      if (request.kind !== 'capture-pool' || owner.props.uid !== target.props.uid)
        throw new Error('Pool capture is not installed for this owner');
      if (!owner.isPaneVisible()) throw new Error('Cannot synchronize a hidden owner');
      owner.syncRendererForVisibility();
      return state.pool;
    },
    requestAcquisition: (owner, pool) => {
      if (request.kind === 'capture-pool' && owner.props.uid === target.props.uid) ensure.call(owner, pool, 'request');
      else owner.ensureWebGLRenderer(pool, 'request');
    },
    detach: (owner) => owner.detachWebGLRenderer(),
    synchronize: (owner) => owner.syncRendererForVisibility()
  };

  return {uid: target.props.uid, ports, read: () => ({...state}), observePassiveRetry, stop: restore};
}
