/** @file Verify open-event ordering across application launch, decorator import and reload. */
import {createLaunchDiagnostics} from '../../app/utils/launch-diagnostics';
import {buildLaunch} from '../../app/openssh-adapter';
import type {SshDestination} from '../../app/utils/ssh-address';
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import {createOpenPermissionStore} from '../../app/open-permissions';
import {createOpenQueue} from '../../app/window-opens';
import {quietQueueDiagnostics, activationWindow, idleSessions} from '../testUtils/activation-window';

import {registerDesktopOpens} from '../../app/desktop-opens';
type Window = Electron.BrowserWindow;

test('two cold opens and two delayed by decorator import reach the initialized window in order', () => {
  const delivered: string[] = [];
  let active: Window | null = null;
  const app = {
    diagnostics: quietQueueDiagnostics,
    createWindow: () => ({kind: 'not-ready'}) as const,
    getLastFocusedWindow: (): Window | null => active
  };
  const queue = createOpenQueue(app);
  const open = (path: string) => queue.route(() => delivered.push(path));
  const initial = () => delivered.push('default');
  open('cold-a');
  open('cold-b');
  active = activationWindow();
  const deliver = queue.bind(active, idleSessions, undefined, initial);
  open('loading-a');
  open('loading-b');
  expect(delivered).toEqual([]);
  deliver();
  expect(delivered).toEqual(['cold-a', 'cold-b', 'loading-a', 'loading-b']);
  open('ready');
  queue.awaitDocument(active);
  open('reload');
  expect(delivered.at(-1)).toBe('ready');
  deliver();
  expect(delivered.slice(4)).toEqual(['ready', 'default', 'reload']);
});

test('the open that creates a window precedes events while its renderer starts', () => {
  const window = activationWindow();
  let deliver: (() => void) | undefined;
  const delivered: number[] = [];
  let initial: ((win: Window) => void) | undefined;
  const app = {
    diagnostics: quietQueueDiagnostics,
    getLastFocusedWindow: () => (initial ? window : null),
    createWindow: (open?: (win: Window) => void) => {
      initial = open;
      deliver = queue.bind(window, idleSessions, initial, () => {});
      return {kind: 'created'} as const;
    }
  };
  const queue = createOpenQueue(app);
  queue.route(() => delivered.push(1));
  queue.route(() => delivered.push(2));
  if (!initial) throw new Error('Window was not created');
  deliver?.();
  expect(delivered).toEqual([1, 2]);
});

test('startup and stalled-document queues reject overflow without losing accepted opens', () => {
  const delivered: number[] = [];
  let active: Window | null = null;
  const queue = createOpenQueue({
    diagnostics: quietQueueDiagnostics,
    createWindow: () => ({kind: 'not-ready'}) as const,
    getLastFocusedWindow: () => active
  });
  const open = (index: number) => queue.route(() => delivered.push(index));
  for (let index = 0; index < 128; index++) {
    expect(open(index)).toMatchObject({kind: 'queued', phase: 'startup', count: index + 1});
  }
  expect(open(128)).toEqual({kind: 'failed', reason: 'activation-queue-full'});
  active = activationWindow();
  const deliver = queue.bind(active, idleSessions, undefined, () => {});
  for (let index = 128; index < 256; index++) {
    expect(open(index)).toMatchObject({kind: 'queued', phase: 'awaiting-document', count: index - 127});
  }
  expect(open(256)).toEqual({kind: 'failed', reason: 'activation-queue-full'});
  queue.release(active);
  deliver();
  expect(delivered).toEqual([]);
  active = activationWindow();
  const replacement = queue.bind(active, idleSessions, undefined, () => {});
  expect(open(256)).toEqual({kind: 'failed', reason: 'activation-queue-full'});
  replacement();
  expect(delivered).toEqual(Array.from({length: 256}, (_, index) => index));
});

test('file and URL events before configuration wait for window routing', () => {
  // SAFETY: Before start.ts loads, the event emitter has no window helpers.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron.App exposes Node event names and positional arguments.
  const app = new EventEmitter() as Electron.App;
  const permissions = createOpenPermissionStore<Electron.WebContents>();
  const queue = registerDesktopOpens(app, {platform: 'linux', argv: []}, permissions, {
    diagnostics: createLaunchDiagnostics(
      () => 0,
      () => {},
      {warn: () => {}, debug: () => {}}
    ),
    log: {warn: () => {}, debug: () => {}}
  });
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
  const window = Object.assign(activationWindow(), {
    launchSsh: (destination: SshDestination) => {
      const {shellArgs} = buildLaunch(destination, '/usr/bin/ssh');
      delivered.push(shellArgs.join(' '));
    },
    rpc: {
      emit: (name: string) => {
        delivered.push(name);
      }
    }
  });
  queue.bind(window, {launch: window.launchSsh, failed: idleSessions.failed}, undefined, () =>
    delivered.push('default')
  )();
  expect(delivered).toEqual(['-l alice -p 2222 first.example', 'open file', 'example.org']);
  expect(permissions.hasOpenPermission(window.webContents, '/example')).toBe(true);
});

test('a failed queued delivery is reported without stranding the next open', () => {
  const outcomes: unknown[] = [];
  const queue = createOpenQueue<Window>({
    diagnostics: {...quietQueueDiagnostics, deliveryFailed: (failure) => outcomes.push(failure)},
    createWindow: () => ({kind: 'not-ready'}),
    getLastFocusedWindow: () => null
  });
  const error = new Error('delivery failed');
  queue.route(() => {
    throw error;
  });
  queue.route(() => outcomes.push('second'));
  queue.bind(activationWindow(), idleSessions, undefined, () => {})();
  expect(outcomes).toEqual([{kind: 'failed', reason: 'activation-delivery-failed', error}, 'second']);
});

test('a closed loading window returns outstanding opens to the next renderer exactly once', () => {
  const delivered: string[] = [];
  let active = activationWindow();
  const queue = createOpenQueue({
    diagnostics: quietQueueDiagnostics,
    getLastFocusedWindow: () => active,
    createWindow: () => ({kind: 'not-ready'}) as const
  });
  const fallback = () => delivered.push('default');
  const stale = queue.bind(active, idleSessions, () => delivered.push('initial'), fallback);
  queue.route(() => delivered.push('queued'));
  queue.release(active);
  queue.release(active);
  stale();
  expect(delivered).toEqual([]);
  active = activationWindow();
  queue.bind(active, idleSessions, undefined, fallback)();
  expect(delivered).toEqual(['initial', 'queued']);
});
