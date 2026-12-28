/** @file Exercise the real window recovery policy with a recording RPC port. */
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import {reportLaunchFailure} from '../../app/launch-failure';
import {createOpenQueue} from '../../app/window-opens';

const notice = ['add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true}];
const local = ['termgroup add req', {}];

function recorder() {
  const events: unknown[][] = [];
  const emit = (...args: unknown[]) => {
    events.push(args);
    return true;
  };
  return {events, emit};
}

test('an empty window requests a local terminal before reporting failure', () => {
  const rpc = recorder();
  reportLaunchFailure(rpc, true);
  expect(rpc.events).toEqual([local, notice]);
});

test('a populated window reports the failure without another local shell', () => {
  const rpc = recorder();
  reportLaunchFailure(rpc, false);
  expect(rpc.events).toEqual([notice]);
});

test('a failed queued SSH launch reaches the bound empty window once', () => {
  const rpc = recorder();
  // SAFETY: The window binding listens only to navigation events.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron uses positional arguments.
  const window = Object.assign({} as Electron.BrowserWindow, {webContents: new EventEmitter()});
  const queue = createOpenQueue({});
  queue.ssh({kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['offline.invalid']});
  const ready = queue.bind(
    window,
    {
      launch() {
        throw new Error('unavailable');
      },
      failed: () => reportLaunchFailure(rpc, true)
    },
    undefined,
    () => {
      throw new Error('Cold launch was lost');
    }
  );
  expect(rpc.events).toEqual([]);
  ready();
  expect(rpc.events).toEqual([local, notice]);
});
