/** @file Deliver OS activations through an isolated process queue without opening network connections.
 * The suite exercises desktop-opens, launch-diagnostics, openssh-adapter and ssh-arguments.
 */
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import {registerDesktopOpens} from '../../app/desktop-opens';
import {createLaunchDiagnostics} from '../../app/utils/launch-diagnostics';
import {buildLaunch} from '../../app/openssh-adapter';
import {sshArgument} from '../../app/utils/ssh-arguments';

function desktop(platform: string, args: string[], fail = false) {
  // SAFETY: Electron app and webContents expose Node events, exercised without a live desktop.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Model Electron positional arguments.
  const app = new EventEmitter() as Electron.App;
  const received: string[] = [];
  const permissions: string[] = [];
  const warnings: unknown[][] = [];
  const debug: unknown[][] = [];
  const diagnostics = createLaunchDiagnostics(
    () => 0,
    () => {},
    {
      warn: (event, fields) => warnings.push([event, fields]),
      debug: (event, fields) => debug.push([event, fields])
    }
  );
  const queue = registerDesktopOpens(
    app,
    {platform, argv: args},
    {permitOpen: (_owner, path) => permissions.push(path)},
    {
      diagnostics,
      log: {
        warn: (event, fields) => warnings.push([event, fields]),
        debug: (event, fields) => debug.push([event, fields])
      }
    }
  );
  // oxlint-disable-next-line unicorn/prefer-event-target -- Model Electron positional arguments.
  const contents = new EventEmitter();
  // SAFETY: Desktop routing needs only webContents and the file delivery port.
  const window = Object.assign({} as Electron.BrowserWindow, {
    webContents: contents,
    rpc: {emit: () => received.push('file')}
  });
  const bind = (initial?: (window: Electron.BrowserWindow) => void) => {
    app.getLastFocusedWindow = () => window;
    queue.markWindowCreationReady(() => window);
    return queue.bind(
      window,
      {
        launch: (destination) => {
          const {shellArgs} = buildLaunch(destination, '/usr/bin/ssh');
          if (fail) throw new TypeError('PTY unavailable for alice@host:2222');
          received.push(shellArgs.join(' '));
        },
        failed: () => received.push('failed')
      },
      initial,
      () => received.push('default')
    );
  };
  const open = (url: string) => app.emit('open-url', {preventDefault() {}}, url);
  return {
    app,
    received,
    warnings,
    debug,
    bind,
    open,
    contents,
    window,
    permissions,
    markWindowCreationReady: queue.markWindowCreationReady,
    readLaunchCounts: diagnostics.readLaunchCounts
  };
}

for (const platform of ['win32', 'linux']) {
  test(`${platform} gives each desktop process its own launch`, () => {
    const first = desktop(platform, ['hyper', '--', 'ssh://alice@host.example.:22']);
    const second = desktop(platform, ['hyper', 'ssh://host2']);
    expect(first.received).toEqual([]);
    second.bind()();
    first.bind()();
    expect(first.received).toEqual(['-l alice -p 22 host.example.']);
    expect(second.received).toEqual(['host2']);
    expect(first.debug).toEqual([
      ['[desktop-open]', {category: 'queued', count: 1}],
      ['[desktop-open]', {category: 'delivered', count: 1}]
    ]);
  });
}

test('only the final desktop URL is considered and macOS waits for open-url', () => {
  expect(sshArgument('linux', ['hyper', 'ssh://host', 'directory'])).toBeUndefined();
  expect(sshArgument('win32', ['hyper', 'https://example.org'])).toBeUndefined();
  const {received, bind, open, contents} = desktop('darwin', ['hyper', 'ssh://unused']);
  open('ssh://first');
  const ready = bind();
  open('ssh://second');
  expect(received).toEqual([]);
  ready();
  contents.emit('did-start-navigation', {}, '', true, true);
  open('ssh://third');
  contents.emit('did-start-navigation', {}, '', false, true);
  open('ssh://fourth');
  expect(received).toEqual(['first', 'second', 'third']);
  ready();
  expect(received.slice(3)).toEqual(['default', 'fourth']);
});

test('a refused activation leaves the default terminal available and never logs the link', () => {
  for (const platform of ['linux', 'win32', 'darwin']) {
    const url = 'ssh://example.org/not-a-host';
    const {received, warnings, bind, open} = desktop(platform, ['hyper', url]);
    if (platform === 'darwin') open(url);
    bind()();
    expect(received).toEqual(['default']);
    expect(warnings).toEqual([['[desktop-open]', {category: 'invalid-ssh-url', reason: 'syntax'}]]);
  }
});

test('a PTY factory failure does not discard the next file', () => {
  const {app, bind, received, permissions, warnings} = desktop('linux', ['hyper', 'ssh://alice@host:2222'], true);
  const ready = bind();
  let prevented = 0;
  app.emit('open-file', {preventDefault: () => prevented++}, 'file');
  expect(permissions).toEqual([]);
  ready();
  expect(prevented).toBe(1);
  expect(received).toEqual(['failed', 'file']);
  expect(permissions).toEqual(['file']);
  expect(warnings).toEqual([['[desktop-open]', {category: 'ssh-launch-failed', kind: 'TypeError'}]]);
});

test('a desktop activation creates a window when the last one has closed', () => {
  const {app, received, bind, open, window, markWindowCreationReady} = desktop('darwin', []);
  let ready: (() => void) | undefined;
  app.getLastFocusedWindow = () => null;
  markWindowCreationReady((initial) => {
    ready = bind(initial);
    return window;
  });
  open('ssh://host.invalid');
  expect(received).toEqual([]);
  expect(ready).toBeDefined();
  ready?.();
  expect(received).toEqual(['host.invalid']);
});

test('desktop counters distinguish receipt from an unsuccessful launch', () => {
  const {bind, open, readLaunchCounts} = desktop('darwin', [], true);
  bind()();
  const before = readLaunchCounts();
  open('ssh://example.invalid/path');
  open('ssh://example.invalid');
  const after = readLaunchCounts();
  for (const key of ['ssh-accepted', 'ssh-rejected', 'ssh-launch-failed'] as const) {
    expect(after[key]).toBe(before[key] + 1);
  }
});

for (const phase of ['cold', 'waiting', 'ready'] as const) {
  test(`a failed ${phase} file delivery does not interrupt the next activation`, () => {
    const {app, window, received, warnings, bind, open} = desktop('darwin', []);
    const ready = phase === 'cold' ? undefined : bind();
    if (phase === 'ready') ready?.();
    window.rpc.emit = () => {
      throw new TypeError('private path');
    };
    app.emit('open-file', {preventDefault() {}}, 'first');
    open('ssh://second.invalid');
    if (phase !== 'ready') {
      expect(received).toEqual([]);
      (ready ?? bind())();
    }
    expect(received).toEqual(phase === 'cold' ? ['second.invalid'] : ['default', 'second.invalid']);
    expect(warnings).toEqual([
      ['[desktop-open]', {category: 'window-open-failed', reason: 'activation-delivery-failed', kind: 'TypeError'}]
    ]);
  });
}

for (const [reason, kind] of [
  ['window-creation-unavailable', 'unavailable'],
  ['window-creation-failed', 'RangeError'],
  ['window-target-unregistered', 'unknown']
] as const) {
  test(`desktop activation reports ${reason} without launching a session`, () => {
    const {app, window, warnings, received, open, markWindowCreationReady} = desktop('darwin', []);
    app.getLastFocusedWindow = () => (reason === 'window-target-unregistered' ? window : null);
    markWindowCreationReady(
      reason === 'window-creation-unavailable'
        ? null
        : () => {
            throw new RangeError('private details');
          }
    );
    open('ssh://host.invalid');
    expect(received).toEqual([]);
    expect(warnings).toEqual([['[desktop-open]', {category: 'window-open-failed', reason, kind}]]);
  });
}

test('destruction returns accepted opens to the desktop binding before a replacement starts', () => {
  const {bind, open, contents, received} = desktop('darwin', []);
  const stale = bind();
  open('ssh://pending.example');
  contents.emit('destroyed');
  stale();
  expect(received).toEqual([]);
  bind()();
  expect(received).toEqual(['pending.example']);
});
