/** @file Exercise coalesced main-process recovery for failed desktop launches. */
import {EventEmitter} from 'node:events';
import {expect, test} from 'bun:test';
import {createLaunchFailureReporter} from '../../app/launch-failure';
import type {SshLaunch} from '../../app/utils/ssh-launch';
import {createOpenQueue} from '../../app/window-opens';

const notice = ['add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true}];

function recorder() {
  const events: unknown[][] = [];
  const emit = (...args: unknown[]) => {
    events.push(args);
    return true;
  };
  return {events, emit};
}

function recoveryFixture() {
  const rpc = recorder();
  const microtasks: (() => void)[] = [];
  let liveSessions = 0;
  let localSessions = 0;
  const reportFailure = createLaunchFailureReporter({
    rpc,
    hasLiveSession: () => liveSessions > 0,
    startLocalSession: () => {
      liveSessions += 1;
      localSessions += 1;
    },
    scheduleMicrotask: (task) => microtasks.push(task)
  });

  return {
    rpc,
    microtasks,
    reportFailure,
    addLiveSession: () => {
      liveSessions += 1;
    },
    get liveSessions() {
      return liveSessions;
    },
    get localSessions() {
      return localSessions;
    }
  };
}

function bindQueuedLaunches(
  queue: ReturnType<typeof createOpenQueue>,
  reportFailure: () => void,
  launch: (request: SshLaunch) => void
) {
  // SAFETY: The window binding listens only to navigation events.
  // oxlint-disable-next-line unicorn/prefer-event-target -- Electron uses positional arguments.
  const window = Object.assign({} as Electron.BrowserWindow, {webContents: new EventEmitter()});
  return queue.bind(window, {launch, failed: reportFailure}, undefined, () => {
    throw new Error('Cold launch was lost');
  });
}

test('an empty window is notified immediately and recovers in a main-process microtask', () => {
  const recovery = recoveryFixture();
  recovery.reportFailure();

  expect(recovery.rpc.events).toEqual([notice]);
  expect(recovery.localSessions).toBe(0);
  expect(recovery.microtasks).toHaveLength(1);

  recovery.microtasks[0]?.();

  expect(recovery.localSessions).toBe(1);
  expect(recovery.liveSessions).toBe(1);
});

test('a populated window reports the failure without requesting another local session', () => {
  const recovery = recoveryFixture();
  recovery.addLiveSession();
  recovery.reportFailure();

  expect(recovery.rpc.events).toEqual([notice]);
  expect(recovery.microtasks).toHaveLength(0);
  expect(recovery.localSessions).toBe(0);
});

test('two failed queued SSH launches create one local recovery session', () => {
  const recovery = recoveryFixture();
  const queue = createOpenQueue({});
  // Queue before binding to exercise cold opens without starting OpenSSH.
  queue.ssh({kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['offline-one.invalid']});
  queue.ssh({kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['offline-two.invalid']});
  const ready = bindQueuedLaunches(queue, recovery.reportFailure, () => {
    throw new Error('unavailable');
  });

  ready();

  expect(recovery.rpc.events).toEqual([notice, notice]);
  expect(recovery.microtasks).toHaveLength(1);
  expect(recovery.localSessions).toBe(0);

  recovery.microtasks[0]?.();

  expect(recovery.localSessions).toBe(1);
  expect(recovery.liveSessions).toBe(1);
});

test('a later queued SSH success cancels an earlier local recovery', () => {
  const recovery = recoveryFixture();
  const queue = createOpenQueue({});
  const successfulLaunches: string[] = [];
  // A successful fake launch covers the cold valid path without invoking OpenSSH.
  queue.ssh({kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['offline.invalid']});
  queue.ssh({kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['reachable.invalid']});
  const ready = bindQueuedLaunches(queue, recovery.reportFailure, (request) => {
    const host = request.shellArgs.at(-1);
    if (host === 'offline.invalid') throw new Error('unavailable');
    if (host === undefined) throw new Error('missing host');
    successfulLaunches.push(host);
    recovery.addLiveSession();
  });

  ready();

  expect(recovery.rpc.events).toEqual([notice]);
  expect(recovery.microtasks).toHaveLength(1);
  expect(successfulLaunches).toEqual(['reachable.invalid']);
  expect(recovery.liveSessions).toBe(1);
  expect(recovery.localSessions).toBe(0);

  recovery.microtasks[0]?.();

  expect(recovery.liveSessions).toBe(1);
  expect(recovery.localSessions).toBe(0);
});

test('a failed local fallback reports a bounded notice and allows later recovery', () => {
  const rpc = recorder();
  const tasks: (() => void)[] = [];
  const failed = createLaunchFailureReporter({
    rpc,
    hasLiveSession: () => false,
    startLocalSession: () => {
      throw new Error('private local PTY details');
    },
    scheduleMicrotask: (task) => tasks.push(task)
  });
  const queue = createOpenQueue({});
  queue.ssh({kind: 'ssh', shell: '/usr/bin/ssh', shellArgs: ['offline.invalid']});
  const ready = bindQueuedLaunches(queue, failed, () => {
    throw new Error('private SSH details');
  });
  ready();
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).not.toThrow();
  expect(rpc.events).toEqual([
    notice,
    ['add notification', {text: 'Unable to start a local terminal.', url: '', dismissable: true}]
  ]);
  failed();
  expect(tasks).toHaveLength(2);
});
