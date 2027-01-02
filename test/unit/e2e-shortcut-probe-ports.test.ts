/** @file Deterministic request polling, serialization and cancellation through probe ports. */
import {afterEach, expect, test} from 'bun:test';
import {requiredAt} from '../testUtils/required-at';
import type {ShortcutProbePorts} from '../../app/config/e2e-shortcut-probe';
import {
  getElectronMock,
  registerElectronMock,
  resetElectronMock,
  type DebuggerCommandReply
} from '../testUtils/electron-path';

// Each case shares the Electron mock until its afterEach reset.
registerElectronMock();
afterEach(() => resetElectronMock());
const {sendShortcut} = await import('../../app/config/e2e-shortcut-driver');
const {startShortcutProbe} = await import('../../app/config/e2e-shortcut-probe');

type Poll = {run(): void; cancelled: boolean};
type ProbeState = {contents: string; error?: Error; read?: (signal: AbortSignal) => Promise<string>};
function fixture() {
  const state: ProbeState = {contents: ''};
  const reads: Array<{file: string; signal: AbortSignal}> = [];
  const polls: Poll[] = [];
  const markers: string[] = [];
  const order: string[] = [];
  let barriers = 0;
  let removals = 0;
  let scheduled = Promise.withResolvers<Poll>();
  const ports: ShortcutProbePorts = {
    press: sendShortcut,
    readRequestFile(file, signal) {
      reads.push({file, signal});
      order.push('read');
      if (state.read) return state.read(signal);
      if (state.error) return Promise.reject(state.error);
      return Promise.resolve(state.contents);
    },
    registerCompletionBarrier() {
      barriers++;
      order.push('barrier');
      return () => {
        removals++;
      };
    },
    schedulePoll(run) {
      const poll = {run, cancelled: false};
      polls.push(poll);
      scheduled.resolve(poll);
      return () => {
        poll.cancelled = true;
      };
    }
  };
  const nextPoll = async () => {
    const poll = await scheduled.promise;
    scheduled = Promise.withResolvers<Poll>();
    return poll;
  };
  const start = () =>
    startShortcutProbe({isLaneRunning: true, requestFile: 'requests', marker: (line) => markers.push(line), ports});
  return {
    state,
    reads,
    polls,
    markers,
    order,
    ports,
    nextPoll,
    start,
    barriers: () => barriers,
    removals: () => removals
  };
}

test.serial('inactive lanes and absent request paths touch no host port', () => {
  const f = fixture();
  expect(
    startShortcutProbe({isLaneRunning: false, requestFile: 'requests', marker: () => {}, ports: f.ports})
  ).toBeUndefined();
  expect(
    startShortcutProbe({isLaneRunning: true, requestFile: undefined, marker: () => {}, ports: f.ports})
  ).toBeUndefined();
  expect(f.order).toEqual([]);
  expect(f.polls).toEqual([]);
});

test.serial('requests stay serialized, retain tokens and read appended lines only on the next poll', async () => {
  const f = fixture();
  f.state.contents = '#1\tctrl+n\n#2\tctrl+m\n';
  const starts = Array.from({length: 3}, () => Promise.withResolvers<void>());
  const releases = Array.from({length: 3}, () => Promise.withResolvers<void>());
  let presses = 0;
  getElectronMock().BrowserWindow.getFocusedWindow = () => ({
    webContents: {
      sendInputEvent() {},
      debugger: {
        attach() {},
        isAttached: () => false,
        async sendCommand() {
          const index = presses++;
          requiredAt(starts, index).resolve();
          await requiredAt(releases, index).promise;
          return {result: {value: []}};
        }
      }
    }
  });
  const stop = f.start();
  try {
    await requiredAt(starts, 0).promise;
    expect(f.order).toEqual(['barrier', 'read']);
    expect(f.barriers()).toBe(1);
    expect(presses).toBe(1);
    expect(f.polls).toEqual([]);
    f.state.contents += '#3\tctrl+o\n';
    requiredAt(releases, 0).resolve();
    await requiredAt(starts, 1).promise;
    expect(presses).toBe(2);
    expect(f.reads).toHaveLength(1);
    expect(f.polls).toEqual([]);
    requiredAt(releases, 1).resolve();
    const poll = await f.nextPoll();
    expect(f.markers).toEqual([
      '[e2e] shortcut-probe dispatching #1',
      '[e2e] shortcut-probe unbound #1 ctrl+n',
      '[e2e] shortcut-probe dispatching #2',
      '[e2e] shortcut-probe unbound #2 ctrl+m'
    ]);
    poll.run();
    await requiredAt(starts, 2).promise;
    expect(f.reads).toHaveLength(2);
    requiredAt(releases, 2).resolve();
    const pending = await f.nextPoll();
    expect(f.markers.slice(-2)).toEqual([
      '[e2e] shortcut-probe dispatching #3',
      '[e2e] shortcut-probe unbound #3 ctrl+o'
    ]);
    stop?.();
    stop?.();
    expect(pending.cancelled).toBe(true);
    expect(f.removals()).toBe(1);
    expect(requiredAt(f.reads, 0).signal.aborted).toBe(true);
    pending.run();
    expect(f.reads).toHaveLength(2);
    expect(presses).toBe(3);
  } finally {
    stop?.();
    for (const release of releases) release.resolve();
  }
});

test.serial('missing files report once until a successful read and continue polling without timers', async () => {
  const f = fixture();
  f.state.error = new Error('temporarily missing');
  const stop = f.start();
  try {
    let poll = await f.nextPoll();
    poll.run();
    poll = await f.nextPoll();
    expect(f.markers).toHaveLength(1);
    delete f.state.error;
    poll.run();
    poll = await f.nextPoll();
    f.state.error = new Error('missing again');
    poll.run();
    await f.nextPoll();
    expect(f.markers).toHaveLength(2);
    expect(f.reads).toHaveLength(4);
  } finally {
    stop?.();
  }
});

test.serial('stop aborts an in-flight read and suppresses its late contents and future polls', async () => {
  const f = fixture();
  const pending = Promise.withResolvers<string>();
  f.state.read = () => pending.promise;
  const stop = f.start();
  expect(f.reads).toHaveLength(1);
  stop?.();
  expect(requiredAt(f.reads, 0).signal.aborted).toBe(true);
  pending.resolve('#1\tctrl+n\n');
  await pending.promise;
  await Promise.resolve();
  expect(f.markers).toEqual([]);
  expect(f.polls).toEqual([]);
  expect(f.removals()).toBe(1);
});

test.serial('stop keeps the completion barrier until an active press succeeds or fails', async () => {
  for (const shouldFail of [false, true]) {
    const f = fixture();
    f.state.contents = '#1\tctrl+n\n#2\tctrl+m\n';
    const begun = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<DebuggerCommandReply>();
    const removed = Promise.withResolvers<void>();
    const register = f.ports.registerCompletionBarrier;
    f.ports.registerCompletionBarrier = () => {
      const cleanup = register();
      return () => {
        cleanup();
        removed.resolve();
      };
    };
    let stop: (() => void) | undefined;
    let presses = 0;
    getElectronMock().BrowserWindow.getFocusedWindow = () => ({
      webContents: {
        sendInputEvent() {},
        debugger: {
          attach() {},
          isAttached: () => false,
          sendCommand() {
            presses++;
            stop?.();
            begun.resolve();
            return pending.promise;
          }
        }
      }
    });
    stop = f.start();
    try {
      await begun.promise;
      stop?.();
      expect(requiredAt(f.reads, 0).signal.aborted).toBe(true);
      expect(f.removals()).toBe(0);
      expect(f.polls).toEqual([]);
      if (shouldFail) pending.reject(new Error('press failed'));
      else pending.resolve({result: {value: []}});
      await removed.promise;
      expect(f.removals()).toBe(1);
      expect(presses).toBe(1);
      expect(f.markers).toHaveLength(2);
      expect(f.markers[1]).toContain(shouldFail ? 'failed #1' : 'unbound #1');
      expect(f.reads).toHaveLength(1);
      expect(f.polls).toEqual([]);
      stop?.();
      expect(f.removals()).toBe(1);
    } finally {
      pending.resolve({result: {value: []}});
      stop?.();
    }
  }
});
