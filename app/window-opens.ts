/** @file Buffer desktop activations for the selected window until its renderer is listening. */
import type {BrowserWindow} from 'electron';
import type {SshLaunch} from './utils/ssh-launch';

type Open = (window: BrowserWindow) => void;
type SessionPort = {launch: (request: SshLaunch) => void; failed: () => void};
type Target = {waiting?: Open[]; sessions: SessionPort};
type Windows = Partial<Pick<Electron.App, 'createWindow' | 'getLastFocusedWindow'>>;

// Arbitrary error names and messages can contain connection details.
function failureKind(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  return ['Error', 'TypeError', 'RangeError', 'SystemError'].includes(error.name) ? error.name : 'other';
}

/** Example: notify the window and request a local session only for an empty window. */
export function reportLaunchFailure(rpc: Pick<BrowserWindow['rpc'], 'emit'>, empty: boolean) {
  if (empty) rpc.emit('termgroup add req', {});
  rpc.emit('add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true});
}

/** Example: register a window before loading its page and drain early opens on RPC init. */
export function createOpenQueue(app: Windows) {
  const cold: Open[] = [];
  const targets = new WeakMap<BrowserWindow, Target>();

  function targetFor(window: BrowserWindow) {
    const target = targets.get(window);
    if (!target) throw new Error('Desktop target was not registered');
    return target;
  }

  function route(open: Open) {
    const window = app.getLastFocusedWindow?.();
    if (!window) {
      if (app.createWindow) app.createWindow(open);
      else cold.push(open);
      return;
    }
    const {waiting} = targetFor(window);
    if (waiting) waiting.push(open);
    else open(window);
  }

  function ssh(request: SshLaunch) {
    route((window) => {
      const {sessions} = targetFor(window);
      try {
        sessions.launch(request);
      } catch (error) {
        console.warn('[desktop-open]', {category: 'ssh-launch-failed', kind: failureKind(error)});
        sessions.failed();
      }
    });
  }

  function bind(window: BrowserWindow, sessions: SessionPort, initial: Open | undefined, defaultSession: Open) {
    const target: Target = {waiting: [], sessions};
    targets.set(window, target);
    let next = initial ?? defaultSession;
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) target.waiting ??= [];
    });
    return () => {
      const first = cold.length > 0 ? cold.splice(0) : [next];
      next = defaultSession;
      const waiting = target.waiting ?? [];
      target.waiting = undefined;
      for (const open of [...first, ...waiting]) open(window);
    };
  }
  return {bind, route, ssh};
}
export type OpenQueue = ReturnType<typeof createOpenQueue>;
