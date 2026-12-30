/** @file Check directory and file routing without a live shell. */
import {expect, test} from 'bun:test';
import type {Stats} from 'node:fs';
import {createTransportMock} from '../testUtils/transport-mock';
import {createSessionInputHandler} from '../../app/ui/session-input';
import {asSessionId} from '../../app/utils/shared-ids';
import {openPath} from '../../lib/actions/open-path';
import {afterSessionOutput, fileInput} from '../../lib/actions/session-file-transport';
import {droppedInput} from '../../app/utils/dropped-url';
import {openFileKind} from '../../lib/utils/file';

test('directories start exactly one session and never queue terminal input', () => {
  for (const path of ["/tmp/it's a directory", '/tmp/"quotes"', '/tmp/line\nbreak']) {
    expect(openPath(path, 'directory')).toEqual({ok: true, kind: 'directory', cwd: path});
  }
});

test('controls in file names never reach either insertion route', () => {
  for (const character of ['\n', '\r', '\t', '\u001B', '\u007F', '\u009B', '\u2028', '\u2029']) {
    const file = `one${character}two`;
    expect(openPath(file, 'regular-file')).toEqual({ok: false, reason: 'control-character'});
    expect(droppedInput(`file:///C:/${encodeURIComponent(file)}`, process.platform)).toEqual({
      ok: false,
      reason: 'control-character'
    });
  }
  expect(openPath('one two', 'regular-file')).toEqual({ok: true, kind: 'regular-file', path: 'one two'});
});

test('the receiving shell quotes one file and only submits accepted executables', () => {
  const uid = asSessionId('receiving-session');
  const writes: string[] = [];
  const session = {shell: 'bash', pty: {pid: 42, process: 'pwsh'}, write: (value: string) => writes.push(value)};
  const receive = createSessionInputHandler({
    sessions: new Map([[uid, session]]),
    now: () => 0,
    record: () => {},
    report: () => {},
    foregroundExecutable: () => session.pty.process,
    platform: 'linux'
  });
  receive({uid, ...fileInput("a b'c", 'regular-file')});
  receive({uid, ...fileInput("a b'c", 'executable-file')});
  expect(writes).toEqual(["'a b''c'", "& 'a b''c'\n"]);
  for (const control of ['\r', '\t', '\n', '\u001B', '\u2028', '\u2029']) {
    receive({uid, ...fileInput(`bad${control}`, 'executable-file')});
  }
  session.pty.process = 'unknown';
  receive({uid, ...fileInput('ignored', 'executable-file')});
  expect(writes).toHaveLength(2);
});

test('an unverified ConPTY session cannot auto-submit a file', () => {
  const uid = asSessionId('windows-session');
  const writes: string[] = [];
  const session = {shell: 'cmd.exe', pty: {process: 'terminal'}, write: (value: string) => writes.push(value)};
  const receive = createSessionInputHandler({
    sessions: new Map([[uid, session]]),
    now: () => 0,
    record: () => {},
    report: () => {},
    foregroundExecutable: () => {
      throw new Error('Unexpected Linux lookup');
    },
    platform: 'win32'
  });
  receive({uid, ...fileInput('run.exe', 'executable-file')});
  expect(writes).toEqual([]);
  // SAFETY: openFileKind reads only these three Stats members.
  const fileStats = {isDirectory: () => false, isFile: () => true, mode: 0o755} as Stats;
  const kind = openFileKind(fileStats, 'win32');
  expect(kind).toBe('regular-file');
  if (kind === 'directory') throw new Error('A regular file cannot open as a directory');
  receive({uid, ...fileInput('read me.txt', kind)});
  expect(writes).toEqual(['"read me.txt"']);
});

test('only the target session triggers insertion, exactly once and never after exit', () => {
  const uid = asSessionId('00000000-0000-4000-8000-000000000001');
  const other = asSessionId('00000000-0000-4000-8000-000000000002');
  for (const closed of [true, false]) {
    const {transportMock: events, state} = createTransportMock();
    const writes: string[] = [];
    // SAFETY: The mock forwards the exact payloads below, but erases listener parameter types.
    afterSessionOutput(
      events as Parameters<typeof afterSessionOutput>[0],
      uid,
      () => writes.push('file'),
      () => writes.push('cancelled')
    );
    events.emit('session data', `${other}prompt`);
    events.emit('session exit', {uid: other});
    expect(writes).toEqual([]);
    if (closed) events.emit('session exit', {uid});
    events.emit('session data', `${uid}prompt`);
    events.emit('session data', `${uid}echo`);
    expect(writes).toEqual(closed ? ['cancelled'] : ['file']);
    expect(state.listenersByEvent).toEqual({});
  }
});
