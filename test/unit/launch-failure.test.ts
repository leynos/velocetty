/** @file Exercise coalesced main-process recovery for failed desktop launches.
 * The suite exercises launch-failure, launch-diagnostics, ssh-address, window-activation and window-opens.
 */
import {expect, test} from 'bun:test';
import {
  createLaunchFailureNotificationCommand,
  createLaunchFailureReporter,
  createLiveSessionQuery
} from '../../app/launch-failure';
import type {RecoveryOutcome} from '../../app/utils/launch-diagnostics';
import type {SshDestination} from '../../app/utils/ssh-address';
import {windowLaunchNotifications} from '../../app/ui/window-activation';
import {createOpenQueue} from '../../app/window-opens';

const notice = ['add notification', {text: 'Unable to start OpenSSH.', url: '', dismissable: true}];
const queueDiagnostics = {
  measureLaunch: (command: () => void) => command(),
  failed: () => {},
  queued: () => {},
  deliveryFailed: (failure: unknown) => {
    throw new Error('Unexpected delivery failure', {cause: failure});
  },
  delivered: () => {}
};

function createColdQueue() {
  return createOpenQueue({
    getLastFocusedWindow: () => null,
    createWindow: () => ({kind: 'not-ready'}),
    diagnostics: queueDiagnostics
  });
}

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
  const recoveryOutcomes: RecoveryOutcome[] = [];
  let liveSessions = 0;
  let localSessions = 0;
  const reportFailure = createLaunchFailureReporter({
    notify: windowLaunchNotifications(rpc),
    readLiveSessionCount: () => liveSessions,
    startLocalSession: () => {
      liveSessions += 1;
      localSessions += 1;
    },
    reportRecovery: (outcome) => recoveryOutcomes.push(outcome),
    scheduleMicrotask: (task) => microtasks.push(task)
  });

  return {
    rpc,
    microtasks,
    recoveryOutcomes,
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
  launch: (request: SshDestination) => void
) {
  return queue.bind({}, {launch, failed: reportFailure}, undefined, () => {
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
  expect(recovery.recoveryOutcomes).toEqual(['started', 'succeeded']);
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
  const queue = createColdQueue();
  // Queue before binding to exercise cold opens without starting OpenSSH.
  queue.ssh({kind: 'destination', host: 'offline-one.invalid', login: '', port: ''});
  queue.ssh({kind: 'destination', host: 'offline-two.invalid', login: '', port: ''});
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
  const queue = createColdQueue();
  const successfulLaunches: string[] = [];
  // A successful fake launch covers the cold valid path without invoking OpenSSH.
  queue.ssh({kind: 'destination', host: 'offline.invalid', login: '', port: ''});
  queue.ssh({kind: 'destination', host: 'reachable.invalid', login: '', port: ''});
  const ready = bindQueuedLaunches(queue, recovery.reportFailure, (request) => {
    const host = request.host;
    if (host === 'offline.invalid') throw new Error('unavailable');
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
  const recoveryOutcomes: RecoveryOutcome[] = [];
  const failed = createLaunchFailureReporter({
    notify: windowLaunchNotifications(rpc),
    readLiveSessionCount: () => 0,
    startLocalSession: () => {
      throw new Error('private local PTY details');
    },
    reportRecovery: (outcome) => recoveryOutcomes.push(outcome),
    scheduleMicrotask: (task) => tasks.push(task)
  });
  const queue = createColdQueue();
  queue.ssh({kind: 'destination', host: 'offline.invalid', login: '', port: ''});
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
  expect(recoveryOutcomes).toEqual(['started', 'failed']);
  failed();
  expect(tasks).toHaveLength(2);
});

test('the live-session query reads the supplied count without mutating it', () => {
  let count = 0;
  const hasLiveSession = createLiveSessionQuery(() => count);
  expect(hasLiveSession()).toBe(false);
  count = 1;
  expect(hasLiveSession()).toBe(true);
  expect(count).toBe(1);
});

test('the notification command sends fixed SSH and recovery messages through its sink', () => {
  const messages: string[] = [];
  const notify = createLaunchFailureNotificationCommand((message) => messages.push(message));
  notify('ssh-launch-failed');
  notify('local-recovery-failed');
  expect(messages).toEqual(['Unable to start OpenSSH.', 'Unable to start a local terminal.']);
});

test('a replacement window delivers cold opens before its own initial activation', () => {
  const received: string[] = [];
  const sessions = {launch: () => {}, failed: () => {}};
  const defaultSession = () => received.push('default');
  let ready: (() => void) | undefined;
  let starting = true;
  const queue = createOpenQueue({
    getLastFocusedWindow: () => null,
    createWindow: (initial) => {
      if (starting) return {kind: 'not-ready'};
      ready = queue.bind({}, sessions, initial, defaultSession);
      return {kind: 'created'};
    },
    diagnostics: queueDiagnostics
  });
  queue.route(() => received.push('cold'));
  const first = {};
  queue.bind(first, sessions, undefined, defaultSession);
  // The first window closes without its init event, leaving no focused target.
  starting = false;
  queue.route(() => received.push('replacement'));
  ready?.();
  expect(received).toEqual(['cold', 'replacement']);
  ready?.();
  expect(received).toEqual(['cold', 'replacement', 'default']);
});
