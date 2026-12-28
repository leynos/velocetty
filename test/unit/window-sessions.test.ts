/**
 * @file Exercise registerWindowSessions through a window's RPC and output ports.
 *
 * The fake PTY and process directories isolate session creation, decorated IDs,
 * input routing and cleanup from Electron and the host file system.
 */
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {registerWindowSessions, type SessionPorts, type SessionRpc} from '../../app/ui/window-sessions';
import {sshLaunch} from '../../app/utils/ssh-launch';
import {asSessionId} from '../../app/utils/shared-ids';

function fakeSession() {
  const writes: string[] = [];
  const sizes: Array<{cols: number; rows: number}> = [];
  let onExit: (() => void) | undefined;
  return {
    shell: 'bash',
    profile: 'default',
    pty: {pid: 42, process: 'bash'},
    writes,
    sizes,
    on: (_event: 'exit', handler: () => void) => {
      onExit = handler;
    },
    exit: () => onExit?.(),
    resize: (size: {cols: number; rows: number}) => sizes.push(size),
    write: (value: string) => writes.push(value)
  };
}

type FakeSession = ReturnType<typeof fakeSession>;
type Options = Parameters<SessionPorts<FakeSession>['create']>[0];

function fixture(decoratedId?: string, createSession: (options: Options) => FakeSession = () => fakeSession()) {
  // eslint-disable-next-line unicorn/prefer-event-target -- Mirror the EventEmitter RPC interface used by the window.
  const bus = new EventEmitter();
  const events: unknown[] = [];
  const rpc: SessionRpc = {
    on: (event, handler) => bus.on(event, handler),
    emit: (event, value) => events.push([event, value])
  };
  const sessions = new Map<string, FakeSession>();
  const created: Options[] = [];
  const attached: Array<[string, FakeSession]> = [];
  const forgotten: string[] = [];
  const restoredDirectories: string[] = [];
  const samples: Array<[string, number]> = [];
  const ports: SessionPorts<FakeSession> = {
    nextId: () => `generated-${created.length}`,
    takeDirectory: (path) => path === '/chosen',
    restoreDirectory: (path) => restoredDirectories.push(path),
    hasProfile: (name) => name === 'work',
    profileConfig: () => ({workingDirectory: '/default', shell: 'bash', shellArgs: []}),
    decorate: (options) => (decoratedId ? {...options, uid: asSessionId(decoratedId)} : options),
    create: (options) => {
      created.push(options);
      return createSession(options);
    },
    launchArgument: () => '/launch',
    homeDirectory: '/home',
    paths: path.posix,
    directories: {
      isAbsolute: path.posix.isAbsolute,
      exists: (cwd) => cwd === '/active',
      read: (pid) => (pid === 42 ? '/active' : null),
      reportReadError: (error) => {
        throw error;
      }
    },
    input: {
      platform: 'linux',
      foregroundExecutable: () => '/bin/bash',
      report: () => {
        throw new Error('unexpected refusal');
      },
      now: () => 20,
      record: (uid, elapsed) => samples.push([uid, elapsed])
    },
    rendererInfo: () => {},
    forgetRenderer: (uid) => forgotten.push(uid)
  };
  const warnings: string[][] = [];
  const launchSsh = registerWindowSessions({
    warn: (channel, category) => warnings.push([channel, category]),
    rpc,
    sessions,
    ports,
    configuration: () => ({preserveCWD: true}),
    profileName: 'default',
    outputRouter: {attach: (uid, session) => attached.push([uid, session])}
  });
  return {launchSsh, bus, events, sessions, created, attached, forgotten, samples, restoredDirectories, warnings};
}

for (const decoratedId of [undefined, 'decorated']) {
  const uid = decoratedId ?? 'generated-0';
  test(`registers, routes and releases only the announced identifier ${uid}`, () => {
    const {bus, events, sessions, attached, created, samples, forgotten} = fixture(decoratedId);
    bus.emit('new', {rows: 24, cols: 80});
    expect([...sessions.keys()]).toEqual([uid]);
    const session = sessions.get(uid);
    if (!session) throw new Error('missing registered session');
    expect(attached).toEqual([[uid, session]]);
    expect(created).toMatchObject([{uid, cwd: '/launch'}]);
    expect(events).toEqual([
      [
        'session add',
        {
          uid,
          rows: 24,
          cols: 80,
          profile: 'default',
          shell: 'bash',
          pid: 42,
          splitDirection: undefined,
          activeUid: undefined
        }
      ]
    ]);
    bus.emit('data', {uid, data: 'a b', escaped: true, inputSentAtMs: 12});
    bus.emit('resize', {uid, cols: 90, rows: 25});
    expect(session.writes).toEqual(["'a b'"]);
    expect(session.sizes).toEqual([{cols: 90, rows: 25}]);
    expect(samples).toEqual([[uid, 8]]);
    bus.emit('exit', {uid});
    expect(events.at(-1)).toEqual(['session exit', {uid}]);
    expect(forgotten).toEqual([uid]);
    expect(sessions.size).toBe(0);
  });
}

test('a split uses the active session directory before the launch argument', () => {
  const {bus, created} = fixture();
  bus.emit('new', {});
  bus.emit('new', {activeUid: 'generated-0'});
  expect(created.map(({cwd}) => cwd)).toEqual(['/launch', '/active']);
});

test('rejects an unsupported session option before creating a PTY', () => {
  const {bus, created, attached, events, sessions} = fixture();
  bus.emit('new', {unexpected: 'private'});
  expect(created).toEqual([]);
  expect(attached).toEqual([]);
  expect(sessions.size).toBe(0);
  expect(events).toEqual([
    [
      'add notification',
      {
        text: 'Unable to create session: Session option "unexpected" is not supported.',
        url: '',
        dismissable: true
      }
    ]
  ]);
});

test('an occupied decorated identifier leaves the original session reachable', () => {
  const uid = 'private-id';
  const {bus, sessions, events, created, attached} = fixture(uid);
  bus.emit('new', {});
  const original = sessions.get(uid);
  bus.emit('new', {});
  expect(created).toHaveLength(1);
  expect(attached).toHaveLength(1);
  expect(events.slice(1)).toEqual([
    [
      'add notification',
      {
        text: 'Unable to create session: Session identifier is already in use.',
        url: '',
        dismissable: true
      }
    ]
  ]);
  expect(sessions.get(uid)).toBe(original);
  bus.emit('data', {uid, data: 'still live'});
  expect(original?.writes).toEqual(['still live']);
});

test('the launch request follows the decorated session without entering PTY options', () => {
  const requestId = '7238a1b4-20b0-487f-a717-b84acf7e6d66';
  const {bus, created, events, sessions} = fixture('decorated');
  bus.emit('new', {requestId, cwd: '/chosen'});
  expect([...sessions.keys()]).toEqual(['decorated']);
  expect(created).toMatchObject([{uid: 'decorated', cwd: '/chosen'}]);
  expect(created[0]).not.toHaveProperty('requestId');
  expect(events).toMatchObject([['session add', {uid: 'decorated', requestId}]]);
});

test('a failed PTY factory restores its one-shot directory grant', () => {
  const {bus, created, restoredDirectories, warnings} = fixture(undefined, () => {
    throw new Error('PTY creation failed');
  });
  expect(() => bus.emit('new', {cwd: '/chosen'})).toThrow('PTY creation failed');
  expect(created).toHaveLength(1);
  expect(restoredDirectories).toEqual(['/chosen']);
  expect(warnings).toEqual([['window:event', 'pty-creation-failed']]);
});

test('an invalid launch request identifier cannot create a PTY', () => {
  const {bus, created, sessions, events} = fixture();
  bus.emit('new', {requestId: 'invalid'});
  expect(created).toHaveLength(0);
  expect(sessions.size).toBe(0);
  expect(events).toMatchObject([['add notification', {dismissable: true}]]);
});

test('an unknown profile cannot start a session, but a configured profile can', () => {
  const {bus, created, events, warnings} = fixture();
  bus.emit('new', {profile: 'unknown'});
  expect(warnings).toEqual([['window:event', 'unknown-profile']]);
  expect(created).toEqual([]);
  expect(events).toEqual([
    [
      'add notification',
      {
        text: 'Unable to create session: Unknown terminal profile',
        url: '',
        dismissable: true
      }
    ]
  ]);
  bus.emit('new', {profile: 'work'});
  expect(created).toMatchObject([{profile: 'work'}]);
});

test('an unapproved directory cannot override main-process session selection', () => {
  const {bus, created, sessions, events, warnings} = fixture();
  bus.emit('new', {cwd: '/unapproved'});
  expect(warnings).toEqual([['window:event', 'directory-not-granted']]);
  expect(created).toHaveLength(0);
  expect(sessions.size).toBe(0);
  expect(events).toMatchObject([['add notification', {dismissable: true}]]);
});

test('overlapping SSH opens own distinct PTYs without waiting for file-session output', () => {
  const {launchSsh, bus, created, sessions} = fixture();
  const first = sshLaunch('ssh://alice@first.example:2222', '/usr/bin/ssh');
  const second = sshLaunch('ssh://second.example', '/usr/bin/ssh');
  if (!first || !second) throw new Error('Missing SSH fixture');
  launchSsh(first);
  bus.emit('new', {cwd: '/chosen'});
  launchSsh(second);
  expect(created).toHaveLength(3);
  expect(created[0]).toMatchObject({...first, uid: 'generated-0'});
  expect(created[1]).toMatchObject({cwd: '/chosen', shell: 'bash', uid: 'generated-1'});
  expect(created[2]).toMatchObject({...second, uid: 'generated-2'});
  expect([...sessions.values()].map((session) => session.writes)).toEqual([[], [], []]);
});

test('the directory session owns the window before its session add reply is consumed', () => {
  const {bus, events, created} = fixture();
  bus.emit('new', {cwd: '/chosen'});
  bus.emit('ensure session');
  expect(created.map(({cwd}) => cwd)).toEqual(['/chosen']);
  expect(events).toHaveLength(1);
});

test('two refused opens before the first reply share a single fallback', () => {
  const {bus, created} = fixture();
  bus.emit('ensure session');
  bus.emit('ensure session');
  expect(created).toHaveLength(1);
});
