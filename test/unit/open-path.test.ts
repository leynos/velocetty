/** @file Check directory and file routing without a live shell. */
import {expect, test} from 'bun:test';
import {createTransportMock} from '../testUtils/transport-mock';
import {createSessionInputHandler} from '../../app/ui/session-input';
import {asSessionId} from '../../app/utils/shared-ids';
import {afterSessionOutput, fileInput, openPath} from '../../lib/actions/open-path';
import {droppedInput} from '../../app/utils/dropped-url';

function capture(path: string, directory: boolean) {
  const calls: Array<string | undefined> = [];
  openPath(path, directory, {start: (cwd) => calls.push(cwd), queueFile: (file) => calls.push(`file ${file}`)});
  return calls;
}

test('directories start exactly one session and never queue terminal input', () => {
  for (const path of ["/tmp/it's a directory", '/tmp/"quotes"', '/tmp/line\nbreak']) {
    expect(capture(path, true)).toEqual([path]);
  }
});

test('controls in file names never reach either insertion route', () => {
  for (const character of ['\n', '\r', '\t', '\u001B', '\u007F', '\u009B', '\u2028']) {
    const file = `one${character}two`;
    expect(capture(file, false)).toEqual([]);
    expect(droppedInput(`file:///C:/${encodeURIComponent(file)}`)).toBeUndefined();
  }
  expect(capture('one two', false)).toEqual(['file one two', undefined]);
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
  receive({uid, ...fileInput("a b'c", false)});
  receive({uid, ...fileInput("a b'c", true)});
  expect(writes).toEqual(["'a b''c'", "& 'a b''c'\n"]);
  for (const control of ['\r', '\t', '\n', '\u001B', '\u2028', '\u2029']) {
    receive({uid, ...fileInput(`bad${control}`, true)});
  }
  session.pty.process = 'unknown';
  receive({uid, ...fileInput('ignored', true)});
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
  receive({uid, ...fileInput('run.exe', true)});
  expect(writes).toEqual([]);
  receive({uid, ...fileInput('read me.txt', false)});
  expect(writes).toEqual(['"read me.txt"']);
});

test('only the target session triggers insertion, exactly once and never after exit', () => {
  const uid = asSessionId('00000000-0000-4000-8000-000000000001');
  const other = asSessionId('00000000-0000-4000-8000-000000000002');
  for (const closed of [true, false]) {
    const {transportMock: events, state} = createTransportMock();
    const writes: string[] = [];
    // SAFETY: The mock forwards the exact payloads below, but erases listener parameter types.
    afterSessionOutput(events as Parameters<typeof afterSessionOutput>[0], uid, () => writes.push('file'));
    events.emit('session data', `${other}prompt`);
    events.emit('session exit', {uid: other});
    expect(writes).toEqual([]);
    if (closed) events.emit('session exit', {uid});
    events.emit('session data', `${uid}prompt`);
    events.emit('session data', `${uid}echo`);
    expect(writes).toEqual(closed ? [] : ['file']);
    expect(state.listenersByEvent).toEqual({});
  }
});
