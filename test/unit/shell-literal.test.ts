/** @file Verify the shell grammar used for dropped filenames. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {quoteShellLiteral, submitDroppedPath} from '../../app/utils/shell-literal';

const filename = "Archive O'Brien ‘a’ ‚b‛ $name `end";
test('selects the session shell independently of the host', () => {
  for (const shell of ['pwsh', 'pwsh.exe', String.raw`C:\Windows\PowerShell.EXE`]) {
    expect(quoteShellLiteral(filename, shell)).toBe("'Archive O''Brien ‘‘a’’ ‚‚b‛‛ $name `end'");
  }
  expect(quoteShellLiteral("a'b", '/bin/sh')).toBe(String.raw`'a'\''b'`);
  expect(quoteShellLiteral('a b', 'CMD.EXE')).toBe('"a b"');
});

test.skipIf(!Bun.which('pwsh'))(
  'PowerShell reads one unchanged path',
  () => {
    const literal = quoteShellLiteral(filename, 'pwsh');
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::Write(${literal})`], {
      encoding: 'utf8',
      timeout: 15_000
    });
    expect(output).toBe(filename);
  },
  20_000
);

test('refuses controls, ambiguous cmd expansion and unknown foreground programs without a write', () => {
  const writes: string[] = [];
  const session = {shell: 'bash', pty: {process: 'pwsh'}, write: (data: string) => writes.push(data)};
  for (const value of ['a\rb', 'a\nb', 'a\x03b', 'a\x1Bb', 'a\u009Bb']) {
    expect(submitDroppedPath(session, value, 'darwin')).toBe(false);
  }
  session.pty.process = 'cmd.exe';
  for (const value of ['%USERNAME%', '!name!', 'a"b']) expect(submitDroppedPath(session, value, 'darwin')).toBe(false);
  session.pty.process = 'editor';
  expect(submitDroppedPath(session, filename, 'darwin')).toBe(false);
  expect(writes).toEqual([]);
});

test.skipIf(!Bun.which('pwsh'))(
  'submits the drop to nested PowerShell as one unchanged argument',
  () => {
    const command = ['function Read-Drop { ConvertTo-Json -Compress -InputObject $args }; Read-Drop '];
    const session = {shell: '/bin/bash', pty: {process: 'pwsh'}, write: (data: string) => command.push(data)};
    expect(submitDroppedPath(session, filename, 'darwin')).toBe(true);
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command.join('')], {
      encoding: 'utf8',
      timeout: 15_000
    });
    expect(JSON.parse(output)).toEqual([filename]);
  },
  20_000
);
