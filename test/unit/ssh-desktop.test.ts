/** @file Deliver OS activations through an isolated process queue without opening network connections. */
import {EventEmitter} from 'node:events';
import {expect, spyOn, test} from 'bun:test';
import {registerDesktopOpens} from '../../app/desktop-opens';
import {createLaunchDiagnostics} from '../../app/utils/launch-diagnostics';
import {buildLaunch} from '../../app/utils/ssh-launch';
import {sshArgument} from '../../app/utils/ssh-arguments';

function desktop(platform: string, args: string[], fail = false) {
  // SAFETY: Electron app and webContents expose Node events, exercised without a live desktop.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Model Electron positional arguments.
  const app = new EventEmitter() as Electron.App;
  const received: string[] = [];
  const diagnostics = createLaunchDiagnostics(
    () => 0,
    () => {}
  );
  const queue = registerDesktopOpens(
    app,
    {platform, argv: args},
    {permitOpen() {}},
    {diagnostics, executable: '/usr/bin/ssh'}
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
  return {app, received, bind, open, contents, window, readLaunchCounts: diagnostics.readLaunchCounts};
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
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const platform of ['linux', 'win32', 'darwin']) {
      const url = 'ssh://example.org/not-a-host';
      const {received, bind, open} = desktop(platform, ['hyper', url]);
      if (platform === 'darwin') open(url);
      bind()();
      expect(received).toEqual(['default']);
    }
    expect(warn.mock.calls).toEqual(
      Array.from({length: 3}, () => ['[desktop-open]', {category: 'invalid-ssh-url', reason: 'syntax'}])
    );
  } finally {
    warn.mockRestore();
  }
});

test('a PTY factory failure does not discard the next file', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const {app, bind, received} = desktop('linux', ['hyper', 'ssh://alice@host:2222'], true);
    const ready = bind();
    app.emit('open-file', {preventDefault() {}}, 'file');
    ready();
    expect(received).toEqual(['failed', 'file']);
    expect(warn.mock.calls).toEqual([['[desktop-open]', {category: 'ssh-launch-failed', kind: 'TypeError'}]]);
  } finally {
    warn.mockRestore();
  }
});

test('a desktop activation creates a window when the last one has closed', () => {
  const {app, received, bind, open, window} = desktop('darwin', []);
  let ready: (() => void) | undefined;
  app.getLastFocusedWindow = () => null;
  app.createWindow = (initial) => {
    ready = bind(initial);
    return window;
  };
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
