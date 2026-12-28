/** @file Verify open-event ordering across application launch, decorator import and reload. */
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import {createOpenPermissionStore} from '../../app/open-permissions';
import {deliverOpens, routeOpen, registerWindowOpens} from '../../app/window-opens';

type Window = {pendingOpens?: Array<(win: Window) => void>};

test('two cold opens and two delayed by decorator import reach the initialized window in order', () => {
  const delivered: string[] = [];
  let active: Window | null = null;
  const app = {getLastFocusedWindow: (): Window | null => active, pendingOpens: undefined};
  const open = (path: string) => routeOpen<Window>(app, () => delivered.push(path));
  const initial = () => delivered.push('default');
  open('cold-a');
  open('cold-b');
  active = {pendingOpens: []};
  open('loading-a');
  open('loading-b');
  expect(delivered).toEqual([]);
  deliverOpens<Window>(app, active, initial);
  expect(delivered).toEqual(['cold-a', 'cold-b', 'loading-a', 'loading-b']);
  open('ready');
  active.pendingOpens = [];
  open('reload');
  expect(delivered.at(-1)).toBe('ready');
  deliverOpens<Window>(app, active, initial);
  expect(delivered.slice(4)).toEqual(['ready', 'default', 'reload']);
});

test('the open that creates a window precedes events while its renderer starts', () => {
  const window: Window = {pendingOpens: []};
  const delivered: number[] = [];
  let initial: ((win: Window) => void) | undefined;
  const app = {
    getLastFocusedWindow: () => (initial ? window : null),
    createWindow: (open: (win: Window) => void) => {
      initial = open;
      return window;
    }
  };
  routeOpen<Window>(app, () => delivered.push(1));
  routeOpen<Window>(app, () => delivered.push(2));
  if (!initial) throw new Error('Window was not created');
  deliverOpens<Window>({}, window, initial);
  expect(delivered).toEqual([1, 2]);
});

test('file and URL events before configuration wait for window routing', () => {
  // SAFETY: Before start.ts loads, the event emitter has no window helpers.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron.App exposes Node event names and positional arguments.
  const app = new EventEmitter() as Electron.App;
  const permissions = createOpenPermissionStore<Electron.WebContents>();
  registerWindowOpens(app, permissions);
  let acknowledgements = 0;
  const event = {
    preventDefault() {
      acknowledgements++;
    }
  };
  const delivered: string[] = [];
  app.emit('open-url', event, 'ssh://alice@first.example:2222');
  app.emit('open-url', event, 'https://invalid.example');
  app.emit('open-file', event, '/example');
  app.emit('open-url', event, 'ssh://example.org');
  expect(acknowledgements).toBe(4);
  expect(delivered).toEqual([]);
  // SAFETY: Only the owner, SSH launch and file event ports are used.
  const window = Object.assign({} as Electron.BrowserWindow, {
    webContents: {},
    launchSsh: ({shellArgs}: {shellArgs: string[]}) => {
      delivered.push(shellArgs.join(' '));
    },
    rpc: {
      emit: (name: string) => {
        delivered.push(name);
      }
    }
  });
  deliverOpens<Electron.BrowserWindow>(app, window, () => delivered.push('default'));
  expect(delivered).toEqual(['-l alice -p 2222 first.example', 'open file', 'example.org']);
  expect(permissions.hasOpenPermission(window.webContents, '/example')).toBe(true);
});
