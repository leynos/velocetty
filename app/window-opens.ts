/** @file Buffer desktop activations for the selected window until its renderer is listening. */
import type {BrowserWindow} from 'electron';
import type {SshDestination} from './utils/ssh-address';

type Open = (window: BrowserWindow) => void;
type SessionPort = {launch: (request: SshDestination) => void; failed: () => void};
type Target = {waiting?: Open[]; sessions: SessionPort};
type Windows = Partial<Pick<Electron.App, 'createWindow' | 'getLastFocusedWindow'>>;

type Diagnostics = {
  measureLaunch: (command: () => void) => void;
  failed: (error: unknown) => void;
  queued: (count: number) => void;
  delivered: (count: number) => void;
};

/** Example: register a window before loading its page and drain early opens on RPC init. */
export function createOpenQueue(app: Windows, diagnostics?: Diagnostics) {
  const cold: Open[] = [];
  const targets = new WeakMap<BrowserWindow, Target>();

  function targetFor(window: BrowserWindow) {
    const target = targets.get(window);
    if (!target) throw new Error('Desktop target was not registered');
    return target;
  }

  function enqueueCold(open: Open) {
    cold.push(open);
    diagnostics?.queued(cold.length);
  }

  function route(open: Open) {
    const window = app.getLastFocusedWindow?.();
    if (!window) {
      if (app.createWindow) app.createWindow(open);
      else enqueueCold(open);
      return;
    }
    const {waiting} = targetFor(window);
    if (waiting) waiting.push(open);
    else open(window);
  }

  function ssh(request: SshDestination) {
    route((window) => {
      const {sessions} = targetFor(window);
      const launch = () => {
        try {
          sessions.launch(request);
        } catch (error) {
          diagnostics?.failed(error);
          sessions.failed();
        }
      };
      if (diagnostics) diagnostics.measureLaunch(launch);
      else launch();
    });
  }

  function drainCold(fallback: Open) {
    if (cold.length === 0) return [fallback];
    const queued = cold.splice(0);
    diagnostics?.delivered(queued.length);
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
