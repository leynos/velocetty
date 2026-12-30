/** @file Buffer desktop activations through explicit window-creation states.
 * desktop-opens uses createOpenQueue to bind window-activation to pending requests. WindowCreationResult
 * describes creation attempts and OpenRouteResult reports delivery to desktop-activation.
 */
import type {SshDestination} from './utils/ssh-address';

type Open<Handle> = (window: Handle) => void;
type SessionPort = {launch: (request: SshDestination) => void; failed: () => void};
type Target<Handle> = {initial: Open<Handle> | undefined; waiting?: Open<Handle>[]; sessions: SessionPort};
const MAX_PENDING_ACTIVATIONS = 128;

export type WindowCreationResult =
  | Readonly<{kind: 'created'}>
  | Readonly<{kind: 'not-ready'}>
  | Readonly<{kind: 'unavailable'}>
  | Readonly<{kind: 'failed'; error: unknown}>;

export type OpenRouteResult =
  | Readonly<{kind: 'delivered'}>
  | Readonly<{kind: 'queued'; phase: 'startup' | 'awaiting-document'; count: number}>
  | Readonly<{kind: 'window-created'}>
  | Readonly<{
      kind: 'failed';
      reason:
        | 'window-creation-unavailable'
        | 'window-creation-failed'
        | 'window-target-unregistered'
        | 'activation-queue-full'
        | 'activation-delivery-failed';
      error?: unknown;
    }>;

export type OpenQueueDiagnostics = Readonly<{
  deliveryFailed: (failure: Extract<OpenRouteResult, {kind: 'failed'}>) => void;
  measureLaunch: (command: () => void) => void;
  failed: (error: unknown) => void;
  queued: (count: number) => void;
  delivered: (count: number) => void;
}>;

export type OpenQueueDependencies<Handle> = Readonly<{
  getLastFocusedWindow: () => Handle | null;
  createWindow: (open: Open<Handle>) => WindowCreationResult;
  diagnostics: OpenQueueDiagnostics;
}>;

function invoke<Handle>(open: Open<Handle>, window: Handle): OpenRouteResult {
  try {
    open(window);
    return {kind: 'delivered'};
  } catch (error) {
    return {kind: 'failed', reason: 'activation-delivery-failed', error};
  }
}

/** Example: an early request returns `queued/startup` until a window is available. */
export function createOpenQueue<Handle extends object>({
  getLastFocusedWindow,
  createWindow,
  diagnostics
}: OpenQueueDependencies<Handle>) {
  const cold: Open<Handle>[] = [];
  // Reserve recovery space before accepting a request. A closing window can
  // hand all its requests back even when the startup queue is already full.
  let boundPending = 0;
  const isFull = () => cold.length + boundPending >= 2 * MAX_PENDING_ACTIVATIONS;
  const targets = new WeakMap<Handle, Target<Handle>>();

  function targetFor(window: Handle) {
    return targets.get(window);
  }

  function enqueueCold(open: Open<Handle>): OpenRouteResult {
    if (cold.length >= MAX_PENDING_ACTIVATIONS) return {kind: 'failed', reason: 'activation-queue-full'};
    cold.push(open);
    diagnostics.queued(cold.length);
    return {kind: 'queued', phase: 'startup', count: cold.length};
  }

  function createForOpen(open: Open<Handle>): OpenRouteResult {
    if (isFull()) return {kind: 'failed', reason: 'activation-queue-full'};
    let result: WindowCreationResult;
    try {
      result = createWindow(open);
    } catch (error) {
      return {kind: 'failed', reason: 'window-creation-failed', error};
    }
    switch (result.kind) {
      case 'created': {
        return {kind: 'window-created'};
      }
      case 'not-ready': {
        return enqueueCold(open);
      }
      case 'unavailable': {
        return {kind: 'failed', reason: 'window-creation-unavailable'};
      }
      case 'failed': {
        return {kind: 'failed', reason: 'window-creation-failed', error: result.error};
      }
    }
  }

  function deliver(open: Open<Handle>, window: Handle): OpenRouteResult {
    const target = targetFor(window);
    if (!target) return {kind: 'failed', reason: 'window-target-unregistered'};
    if (target.waiting) {
      if (isFull() || target.waiting.length >= MAX_PENDING_ACTIVATIONS)
        return {kind: 'failed', reason: 'activation-queue-full'};
      target.waiting.push(open);
      boundPending++;
      diagnostics.queued(target.waiting.length);
      return {kind: 'queued', phase: 'awaiting-document', count: target.waiting.length};
    }
    return invoke(open, window);
  }

  function route(open: Open<Handle>): OpenRouteResult {
    const window = getLastFocusedWindow();
    return window ? deliver(open, window) : createForOpen(open);
  }

  function ssh(request: SshDestination): OpenRouteResult {
    return route((window) => {
      const target = targetFor(window);
      if (!target) throw new Error('Desktop target was not registered');
      const launch = () => {
        try {
          target.sessions.launch(request);
        } catch (error) {
          diagnostics.failed(error);
          target.sessions.failed();
        }
      };
      diagnostics.measureLaunch(launch);
    });
  }

  function drainCold(initial: Open<Handle> | undefined, defaultSession: Open<Handle>) {
    if (cold.length === 0) return [initial ?? defaultSession];
    const queued = cold.splice(0);
    diagnostics.delivered(queued.length);
    if (initial) queued.push(initial);
    return queued;
  }

  function bind(
    window: Handle,
    sessions: SessionPort,
    initial: Open<Handle> | undefined,
    defaultSession: Open<Handle>
  ) {
    const target: Target<Handle> = {initial, waiting: [], sessions};
    if (initial) boundPending++;
    targets.set(window, target);
    return () => {
      if (targets.get(window) !== target) return;
      boundPending -= (target.initial ? 1 : 0) + (target.waiting?.length ?? 0);
      const first = drainCold(target.initial, defaultSession);
      target.initial = undefined;
      const waiting = target.waiting ?? [];
      target.waiting = undefined;
      for (const open of [...first, ...waiting]) {
        const result = invoke(open, window);
        if (result.kind === 'failed') diagnostics.deliveryFailed(result);
      }
    };
  }

  function awaitDocument(window: Handle) {
    const target = targetFor(window);
    if (target) target.waiting ??= [];
  }

  // Destruction can race the first renderer handshake or a navigation.
  // Preserve explicit opens only. Creating a shell is the next window's decision.
  function release(window: Handle) {
    const target = targetFor(window);
    if (!target) return;
    targets.delete(window);
    const pending = target.waiting ?? [];
    if (target.initial) pending.unshift(target.initial);
    boundPending -= pending.length;
    cold.push(...pending);
    if (pending.length > 0) diagnostics.queued(cold.length);
  }

  return {bind, route, ssh, awaitDocument, release};
}

export type OpenQueue<Handle extends object> = ReturnType<typeof createOpenQueue<Handle>>;
