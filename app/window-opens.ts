/** @file Buffer desktop activations through explicit window-creation states. */
import type {BrowserWindow} from 'electron';
import type {SshDestination} from './utils/ssh-address';

type Open = (window: BrowserWindow) => void;
type SessionPort = {launch: (request: SshDestination) => void; failed: () => void};
type Target = {waiting?: Open[]; sessions: SessionPort};

export type WindowCreationResult =
  | Readonly<{kind: 'created'}>
  | Readonly<{kind: 'not-ready'}>
  | Readonly<{kind: 'unavailable'}>
  | Readonly<{kind: 'failed'; error: unknown}>;

export type OpenRouteResult =
  | Readonly<{kind: 'delivered'}>
  | Readonly<{kind: 'queued'; phase: 'startup' | 'navigation'; count: number}>
  | Readonly<{kind: 'window-created'}>
  | Readonly<{
      kind: 'failed';
      reason:
        | 'window-creation-unavailable'
        | 'window-creation-failed'
        | 'window-target-unregistered'
        | 'activation-delivery-failed';
      error?: unknown;
    }>;

export type OpenQueueDiagnostics = Readonly<{
  measureLaunch: (command: () => void) => void;
  failed: (error: unknown) => void;
  queued: (count: number) => void;
  delivered: (count: number) => void;
}>;

export type OpenQueueDependencies = Readonly<{
  getLastFocusedWindow: () => BrowserWindow | null;
  createWindow: (open: Open) => WindowCreationResult;
  diagnostics: OpenQueueDiagnostics;
}>;

/** Example: an early request returns `queued/startup` until a window is available. */
export function createOpenQueue({getLastFocusedWindow, createWindow, diagnostics}: OpenQueueDependencies) {
  const cold: Open[] = [];
  const targets = new WeakMap<BrowserWindow, Target>();

  function targetFor(window: BrowserWindow) {
    return targets.get(window);
  }

  function enqueueCold(open: Open): OpenRouteResult {
    cold.push(open);
    diagnostics.queued(cold.length);
    return {kind: 'queued', phase: 'startup', count: cold.length};
  }

  function createForOpen(open: Open): OpenRouteResult {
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

  function deliver(open: Open, window: BrowserWindow): OpenRouteResult {
    const target = targetFor(window);
    if (!target) return {kind: 'failed', reason: 'window-target-unregistered'};
    if (target.waiting) {
      target.waiting.push(open);
      diagnostics.queued(target.waiting.length);
      return {kind: 'queued', phase: 'navigation', count: target.waiting.length};
    }
    try {
      open(window);
      return {kind: 'delivered'};
    } catch (error) {
      return {kind: 'failed', reason: 'activation-delivery-failed', error};
    }
  }

  function route(open: Open): OpenRouteResult {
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

  function drainCold(fallback: Open) {
    if (cold.length === 0) return [fallback];
    const queued = cold.splice(0);
    diagnostics.delivered(queued.length);
    return queued;
  }

  function bind(window: BrowserWindow, sessions: SessionPort, initial: Open | undefined, defaultSession: Open) {
    const target: Target = {waiting: [], sessions};
    targets.set(window, target);
    let next = initial ?? defaultSession;
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) target.waiting ??= [];
    });
    return () => {
      const first = drainCold(next);
      next = defaultSession;
      const waiting = target.waiting ?? [];
      target.waiting = undefined;
      for (const open of [...first, ...waiting]) open(window);
    };
  }

  return {bind, route, ssh};
}

export type OpenQueue = ReturnType<typeof createOpenQueue>;
