/**
 * @file Exercise registerWindowSessions through a window's RPC and output ports.
 *
 * The fake PTY and process directories isolate session creation, decorated IDs,
 * input routing and cleanup from Electron and the host file system.
 */
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {registerWindowSessions, type SessionPorts, type SessionRpc} from '../../app/ui/window-sessions';
import {createDesktopSshLaunchPortFactory} from '../../app/desktop-ssh-launch';
import {buildLaunch} from '../../app/openssh-adapter';
import {asSessionId} from '../../app/utils/shared-ids';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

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
    once: (_event: 'ssh startup exit', _listener: (elapsedMs: number) => void) => {},
    exit: () => onExit?.(),
    resize: (size: {cols: number; rows: number}) => sizes.push(size),
    write: (value: string) => writes.push(value)
  };
}

type FakeSession = ReturnType<typeof fakeSession>;
type Options = Parameters<SessionPorts<FakeSession>['create']>[0];
type SessionStep = {kind: 'new'} | {kind: 'ensure'} | {kind: 'exit'; index: number};

const openExitStep: fc.Arbitrary<SessionStep> = fc.oneof(
  fc.constant({kind: 'new'} as const),
  fc.nat({max: 60}).map((index) => ({kind: 'exit', index}) as const)
);
const sessionStep: fc.Arbitrary<SessionStep> = fc.oneof(openExitStep, fc.constant({kind: 'ensure'} as const));
const openExitSequences = fc
  .array(openExitStep, {maxLength: 60})
  .map((steps): SessionStep[] => [
    ...steps,
    {kind: 'new'},
    {kind: 'new'},
    {kind: 'exit', index: 0},
    {kind: 'new'},
    {kind: 'exit', index: 0}
  ]);
const ensureSequences = fc
  .array(sessionStep, {maxLength: 60})
  .map((steps): SessionStep[] => [
    ...steps,
    {kind: 'ensure'},
    {kind: 'ensure'},
    {kind: 'new'},
    {kind: 'ensure'},
    {kind: 'exit', index: 0},
    {kind: 'ensure'}
  ]);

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
  const sessionFactory = registerWindowSessions({
    warn: (channel, category) => warnings.push([channel, category]),
    rpc,
    sessions,
    ports,
    configuration: () => ({preserveCWD: true}),
    profileName: 'default',
    outputRouter: {attach: (uid, session) => attached.push([uid, session])}
  });
  return {sessionFactory, bus, events, sessions, created, attached, forgotten, samples, restoredDirectories, warnings};
}

function dispatchSessionStep(
  bus: ReturnType<typeof fixture>['bus'],
  step: SessionStep,
  liveUids: string[],
  exitedUids: string[]
) {
  if (step.kind === 'new') {
    bus.emit('new', {});
  } else if (step.kind === 'ensure') {
    bus.emit('ensure session');
  } else if (liveUids.length > 0) {
    const exitIndex = step.index % liveUids.length;
    const uid = liveUids[exitIndex];
    if (!uid) throw new Error(`Missing session at index ${exitIndex}`);
    bus.emit('exit', {uid});
    liveUids.splice(exitIndex, 1);
    exitedUids.push(uid);
  }
}

function expectsCreation(step: SessionStep, liveUids: readonly string[], candidateUid: string) {
  if (step.kind === 'new') return !liveUids.includes(candidateUid);
  return step.kind === 'ensure' && liveUids.length === 0;
}

function verifySessionSequence(steps: readonly SessionStep[], decoratedId?: string) {
  const {bus, sessions, created, forgotten} = fixture(decoratedId);
  const liveUids: string[] = [];
  const exitedUids: string[] = [];

  for (const step of steps) {
    const createdBefore = created.length;
    const candidateUid = decoratedId ?? `generated-${createdBefore}`;
    const shouldCreate = expectsCreation(step, liveUids, candidateUid);

    dispatchSessionStep(bus, step, liveUids, exitedUids);

    if (shouldCreate) {
      const createdUid = created[createdBefore]?.uid;
      if (!createdUid) throw new Error('Expected a newly created session');
      expect(createdUid).toBe(asSessionId(candidateUid));
      liveUids.push(createdUid);
    }

    expect(created).toHaveLength(createdBefore + Number(shouldCreate));
    expect([...sessions.keys()]).toEqual(liveUids);
    expect(new Set(sessions.keys()).size).toBe(liveUids.length);
    expect(forgotten).toEqual(exitedUids);

    if (decoratedId === undefined) {
      const issuedUids = created.map(({uid}) => uid);
      expect(new Set(issuedUids).size).toBe(issuedUids.length);
    }
  }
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
  const {sessionFactory, bus, created, sessions} = fixture();
  const ssh = createDesktopSshLaunchPortFactory({
    build: (destination) => buildLaunch(destination, '/usr/bin/ssh'),
    startupExit: () => {}
  })({
    createOptions: sessionFactory.mintSessionOptions,
    createSession: sessionFactory.createSession,
    attachSession: sessionFactory.attachSession,
    failed: () => {}
  });
  const first = {kind: 'destination', host: 'first.example', login: 'alice', port: '2222'} as const;
  const second = {kind: 'destination', host: 'second.example', login: '', port: ''} as const;
  ssh.launch(first);
  bus.emit('new', {cwd: '/chosen'});
  ssh.launch(second);
  expect(created).toHaveLength(3);
  expect(created[0]).toMatchObject({
    kind: 'ssh',
    shell: '/usr/bin/ssh',
    shellArgs: ['-l', 'alice', '-p', '2222', 'first.example'],
    uid: 'generated-0'
  });
  expect(created[1]).toMatchObject({cwd: '/chosen', shell: 'bash', uid: 'generated-1'});
  expect(created[2]).toMatchObject({
    kind: 'ssh',
    shell: '/usr/bin/ssh',
    shellArgs: ['second.example'],
    uid: 'generated-2'
  });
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

test('generated open and exit sequences keep session UIDs unique and release exited sessions', () => {
  fc.assert(
    fc.property(openExitSequences, (steps) => verifySessionSequence(steps)),
    {numRuns: fastCheckRunCount()}
  );
});

test('generated ensure sequences keep decorated UIDs unique and add a fallback only when empty', () => {
  fc.assert(
    fc.property(ensureSequences, (steps) => verifySessionSequence(steps, 'decorated')),
    {numRuns: fastCheckRunCount()}
  );
});
