/**
 * @file Drive the openFile UI action from filesystem inspection to the receiving shell.
 * Real temporary files distinguish directory starts, unsafe names and queued inputs.
 * Run this fixture serially because the production action imports one transport
 * and notification sink. Resetting them during another stat loses its listeners.
 */
import {afterAll, beforeEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {z} from 'zod';
import {asSessionId, asProfileId} from '@shared/types/common';
import {createSessionInputHandler} from '../../app/ui/session-input';
import {
  createOpenStore,
  inspectPath,
  hasPermit,
  permittedPath,
  resetOpenOwner,
  notification,
  openThroughStore,
  resetTransportMock,
  state,
  transportMock
} from '../testUtils/open-path-action';

const directory = mkdtempSync(path.join(tmpdir(), 'open path-'));
// Force the ConPTY refusal regardless of whether the temp path uses a DOS short name.
const file = path.join(directory, "O'Brien 50%.txt");
const executable = path.join(directory, 'run me');
writeFileSync(executable, '', {mode: 0o700});
const invalid = path.join(directory, 'private\u2029file');
writeFileSync(file, '', {mode: 0o600});
writeFileSync(invalid, '');
afterAll(() => rmSync(directory, {recursive: true, force: true}));
beforeEach(() => {
  resetTransportMock();
  resetOpenOwner();
  notification.mockClear();
});

const uid = asSessionId('00000000-0000-4000-8000-000000000001');
const other = asSessionId('00000000-0000-4000-8000-000000000002');
const input = () => transportMock.emit.mock.calls.filter(([name]) => name === 'data');

test.serial('opening an existing directory requests its cwd without sending cd', async () => {
  await openThroughStore(directory);
  expect(hasPermit(directory)).toBe(false);
  expect(transportMock.emit.mock.calls).toEqual([['new', {cwd: directory, profile: undefined}]]);
  transportMock.emit('session add', {uid});
  transportMock.emit('session data', `${uid}prompt`);
  expect(input()).toEqual([]);
  expect(state.listenersByEvent).toEqual({});
});

test.serial('a refused cold filename requests a local session without sending input', async () => {
  await openThroughStore(invalid);
  expect(transportMock.emit.mock.calls).toEqual([['ensure session']]);
  expect(input()).toEqual([]);
  expect(notification.mock.calls).toEqual([
    ['Unable to open file', 'The file name contains a control character or line separator.']
  ]);
});

test.serial('missing paths expose only a bounded notification', async () => {
  await openThroughStore(path.join(directory, 'private-missing-file'));
  expect(notification.mock.calls).toEqual([['Unable to open path', 'The path no longer exists.']]);
  expect(transportMock.emit.mock.calls).toEqual([['ensure session']]);
});

async function launchFile(target = file, createRequestId?: () => string) {
  await openThroughStore(target, createRequestId);
  expect(hasPermit(target)).toBe(false);
  const calls = transportMock.emit.mock.calls;
  expect(calls).toEqual([['new', expect.objectContaining({requestId: expect.any(String)})]]);
  const launch = z.object({requestId: z.uuid()}).parse(calls[0]?.[1]);
  transportMock.emit('session add', {uid: other, requestId: crypto.randomUUID()});
  transportMock.emit('session data', `${other}prompt`);
  transportMock.emit('session add', {uid, requestId: launch.requestId});
  expect(input()).toEqual([]);
}

test.serial('only matching session output triggers one write with quoting deferred to the receiver', async () => {
  await launchFile();
  const writes: string[] = [];
  const session = {shell: 'bash', pty: {pid: 42, process: 'bash'}, write: (value: string) => writes.push(value)};
  const receive = createSessionInputHandler({
    sessions: new Map([[uid, session]]),
    now: () => 0,
    record: () => {},
    report: () => {},
    foregroundExecutable: () => 'bash',
    platform: process.platform
  });
  transportMock.on('data', (payload) => {
    // SAFETY: the production sendSessionData action constructs the typed payload.
    receive(payload as Parameters<typeof receive>[0]);
  });
  transportMock.emit('session data', `${uid}prompt`);
  transportMock.emit('session data', `${uid}echo`);
  const windows = process.platform === 'win32';
  expect(input()).toEqual([['data', {uid, data: file, escaped: true, inputSentAtMs: undefined}]]);
  expect(writes).toEqual(windows ? [] : [`'${file.replaceAll("'", String.raw`'\''`)}'`]);
});

test.serial('early exit cancels once with no path in the notification', async () => {
  await launchFile();
  transportMock.emit('session exit', {uid});
  transportMock.emit('session data', `${uid}late`);
  expect(input()).toEqual([]);
  expect(notification.mock.calls).toEqual([['Unable to open file', 'The session ended before producing output.']]);
  expect(state.listenersByEvent).toEqual({});
});

test.serial('execute bits request submission only on platforms that can verify the shell', async () => {
  await launchFile(executable);
  transportMock.emit('session data', `${uid}prompt`);
  expect(input()).toEqual([
    [
      'data',
      {uid, data: executable, escaped: process.platform === 'win32' ? true : 'executable', inputSentAtMs: undefined}
    ]
  ]);
});

test.serial('the open action uses its injected request identifier for file correlation', async () => {
  const requestId = '00000000-0000-4000-8000-000000000099';
  await launchFile(file, () => requestId);
  expect(transportMock.emit.mock.calls[0]).toEqual(['new', expect.objectContaining({requestId})]);
  transportMock.emit('session data', `${uid}prompt`);
  expect(input()).toEqual([['data', {uid, data: file, escaped: true, inputSentAtMs: undefined}]]);
});

test.serial('only explicit directory opens request a cwd grant after a plug-in sets cwd', async () => {
  const store = await createOpenStore();
  const {addSession, requestSession} = await import('../../lib/actions/sessions');
  const {requestTermGroup, requestVerticalSplit, requestHorizontalSplit} = await import(
    '../../lib/actions/term-groups'
  );
  const profile = asProfileId('default');
  store.dispatch(addSession({uid, shell: '/bin/bash', pid: 42, profile}));
  store.dispatch({type: 'SESSION_SET_CWD', cwd: 'default-cwd'});
  expect(store.getState().ui.cwd).toBe('default-cwd');
  transportMock.emit.mockClear();
  store.dispatch(requestSession(undefined, {cwd: 'override'}));
  store.dispatch(requestSession());
  store.dispatch(requestTermGroup());
  store.dispatch(requestVerticalSplit());
  store.dispatch(requestHorizontalSplit());
  expect(transportMock.emit.mock.calls).toStrictEqual([
    ['new', {cwd: 'override', profile: undefined}],
    ['new', {activeUid: uid, profile: undefined}],
    ['new', {activeUid: uid, profile, isNewGroup: true}],
    ['new', {activeUid: uid, profile, splitDirection: 'VERTICAL'}],
    ['new', {activeUid: uid, profile, splitDirection: 'HORIZONTAL'}]
  ]);
});

test.serial('a refused filename leaves an existing terminal alone', async () => {
  const store = await createOpenStore();
  const {openFile} = await import('../../lib/actions/ui');
  const {addSession} = await import('../../lib/actions/sessions');
  store.dispatch(addSession({uid, shell: '/bin/bash', pid: 42, profile: asProfileId('default')}));
  transportMock.emit.mockClear();
  const {promise, resolve} = Promise.withResolvers<void>();
  notification.mockImplementation(() => resolve());
  store.dispatch(openFile(permittedPath(invalid)));
  await promise;
  expect(transportMock.emit.mock.calls).toEqual([]);
});

test.serial('a refused open before a directory reply only requests conditional recovery', async () => {
  const store = await createOpenStore();
  const {openFile} = await import('../../lib/actions/ui');
  const directorySent = Promise.withResolvers<void>();
  const requested = () => directorySent.resolve();
  transportMock.on('new', requested);
  try {
    store.dispatch(openFile(permittedPath(directory)));
    await directorySent.promise;
    const refusal = Promise.withResolvers<void>();
    notification.mockImplementation(() => refusal.resolve());
    store.dispatch(openFile(permittedPath(invalid)));
    await refusal.promise;
    expect(transportMock.emit.mock.calls).toEqual([['new', {cwd: directory, profile: undefined}], ['ensure session']]);
  } finally {
    transportMock.off('new', requested);
  }
});

test.serial('a refused open waits for an earlier directory inspection before requesting recovery', async () => {
  const store = await createOpenStore();
  const {openFile} = await import('../../lib/actions/ui');
  const {describeOpenFile} = await import('../../app/utils/describe-open-file');
  const pending = Promise.withResolvers<void>();
  const refusal = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  const requested = () => sent.resolve();
  inspectPath.mockImplementationOnce(async (path) => {
    await pending.promise;
    return describeOpenFile(path);
  });
  notification.mockImplementation(() => refusal.resolve());
  transportMock.on('new', requested);
  try {
    store.dispatch(openFile(permittedPath(directory)));
    store.dispatch(openFile(permittedPath(invalid)));
    await refusal.promise;
    const early = [...transportMock.emit.mock.calls];
    pending.resolve();
    await sent.promise;
    expect(early).toEqual([]);
    expect(transportMock.emit.mock.calls).toEqual([['new', {cwd: directory, profile: undefined}]]);
  } finally {
    pending.resolve();
    transportMock.off('new', requested);
  }
});

test.serial('two overlapping refusals still request one conditional recovery', async () => {
  const store = await createOpenStore();
  const {openFile} = await import('../../lib/actions/ui');
  const both = Promise.withResolvers<void>();
  notification.mockImplementation(() => {
    if (notification.mock.calls.length === 2) both.resolve();
  });
  store.dispatch(openFile(permittedPath(invalid)));
  store.dispatch(openFile(permittedPath(invalid)));
  await both.promise;
  expect(transportMock.emit.mock.calls).toEqual([['ensure session']]);
});

test.serial('rejected inspection recovers an idle window without exposing the path', async () => {
  inspectPath.mockImplementationOnce(async () => {
    throw new Error(file);
  });
  await openThroughStore(file);
  expect(notification.mock.calls).toEqual([['Unable to open path', 'The path could not be inspected.']]);
  expect(transportMock.emit.mock.calls).toEqual([['ensure session']]);
});
