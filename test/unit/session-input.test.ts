/** @file Drive the window's RPC data handler with a controlled clock and foreground process. */
import {expect, test} from 'bun:test';
import {asSessionId} from '../../app/utils/shared-ids';
import {createSessionInputHandler, insertDroppedPath} from '../../app/ui/session-input';
import type {DropSession} from '../../app/utils/foreground-shell';
import {linuxForeground} from '../../app/utils/linux-foreground';

const uid = asSessionId('target');
const brokenPty = {
  get process(): string {
    throw new Error('private process lookup details');
  }
};

function fixture(pty: DropSession['pty'], platform: NodeJS.Platform = 'darwin') {
  const writes: string[] = [];
  const samples: Array<[string, number]> = [];
  const reports: string[][] = [];
  const session = {shell: 'C:\\private\\pwsh.exe', pty, write: (value: string) => writes.push(value)};
  const receive = createSessionInputHandler({
    sessions: new Map([[uid, session]]),
    now: () => 43,
    record: (target, elapsed) => samples.push([target, elapsed]),
    report: (...fields) => reports.push(fields),
    foregroundExecutable: linuxForeground,
    platform
  });
  const send = (data: string, escaped = true) => receive({uid, data, escaped, inputSentAtMs: 40});
  return {writes, samples, reports, send, session};
}

test('ConPTY refuses shell-specific syntax even when the launched shell could quote it', () => {
  const {send, writes, reports, samples} = fixture(brokenPty, 'win32');
  for (const path of ['$HOME', '%TEMP%', 'a!b', 'a"b', 'a“b', 'a`b']) send(path);
  expect(writes).toEqual([]);
  expect(samples).toEqual([]);
  expect(reports).toHaveLength(6);
  send("O'Brien ‘a’");
  expect(writes).toEqual([`"O'Brien ‘a’"`]);
});

test('Linux refuses the launch name returned by node-pty when foreground lookup fails', () => {
  const {send, writes, reports} = fixture({process: 'bash', pid: -1}, 'linux');
  send("O'Brien");
  expect(writes).toEqual([]);
  expect(reports).toEqual([['lookup-failed', 'unknown']]);
});

test('foreground Bash receives a quoted path and ordinary input remains raw', () => {
  const {send, writes, reports} = fixture({process: '/bin/bash'});
  send("O'Brien");
  send('\r', false);
  expect(writes).toEqual([String.raw`'O'\''Brien'`, '\r']);
  expect(reports).toEqual([]);
});

for (const [pty, value, reason, shell] of [
  [null, 'secret', 'missing-pty', 'unknown'],
  [brokenPty, 'secret', 'lookup-failed', 'unknown'],
  [{process: '/private/program'}, 'secret', 'unsupported-shell', 'unknown'],
  [{process: '/private/PWSH'}, 'secret\r', 'control-character', 'pwsh'],
  [{process: 'cmd.exe'}, 'secret%', 'cmd-expansion', 'cmd']
] as const) {
  test(`reports only bounded fields for ${reason} and skips write latency`, () => {
    const {send, reports, samples, writes, session} = fixture(pty);
    send(value);
    expect(reports).toEqual([[reason, shell]]);
    expect(
      insertDroppedPath(session, value, {platform: 'darwin', foregroundExecutable: linuxForeground, report: () => {}})
    ).toBe(false);
    expect(writes).toEqual([]);
    expect(samples).toEqual([]);
  });
}

test('ConPTY rejects UNC and trailing separators but allows ordinary Windows paths', () => {
  const {send, writes, reports, samples} = fixture({process: 'bash'}, 'win32');
  send(String.raw`\\server\share\report.txt`);
  send('C:\\Temp\\');
  send(String.raw`C:\Temp\\dir`);
  expect(writes).toEqual([]);
  expect(samples).toEqual([]);
  expect(reports).toEqual(Array.from({length: 3}, () => ['unsupported-shell', 'unknown']));
  send(String.raw`C:\Temp\dir`);
  expect(writes).toEqual([String.raw`"C:\Temp\dir"`]);
  expect(samples).toEqual([[uid, 3]]);
});

for (const prefix of ["cat '", 'cat "two ', 'cat part', String.raw`cat \ `, 'cat \x1B[D ', 'cat \t ', 'cat \b ']) {
  test(`decline a drop after ambiguous input ${JSON.stringify(prefix)} until cancellation`, () => {
    const {send, writes, samples, reports} = fixture({process: 'bash'});
    send(prefix, false);
    send('two words');
    expect(writes).toEqual([prefix]);
    expect(samples).toHaveLength(1);
    expect(reports).toEqual([['uncertain-boundary', 'unknown']]);
    send('\x03', false);
    send('cat ', false);
    send('two words');
    expect(writes.at(-1)).toBe("'two words'");
  });
}

test('a drop consumes one boundary, and an ordinary space or a fresh line starts another', () => {
  const {send, writes} = fixture({process: 'bash'});
  send('cat', false);
  send(' ', false);
  send('one');
  send('two');
  send(' ', false);
  send('three');
  send('\r', false);
  send('four');
  expect(writes).toEqual(['cat', ' ', "'one'", ' ', "'three'", '\r', "'four'"]);
});

test('Enter inside an open quote does not establish a fresh argument', () => {
  const {send, writes, reports} = fixture({process: 'bash'});
  send("cat '", false);
  send('\r', false);
  send('file');
  expect(writes).toEqual(["cat '", '\r']);
  expect(reports).toEqual([['uncertain-boundary', 'unknown']]);
});

test('a web drop inside an existing quote is refused even after a space', () => {
  const link = 'https://example.org/find?a=1&b=2';
  const {send, writes, reports} = fixture({process: 'bash'});
  send("curl 'two ", false);
  send(link);
  expect(writes).toEqual(["curl 'two "]);
  expect(reports).toEqual([['uncertain-boundary', 'unknown']]);
  send('\x03', false);
  send('curl ', false);
  send(link);
  expect(writes.at(-1)).toBe(`'${link}'`);
});
