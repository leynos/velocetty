/** @file Verify the shell grammar used for dropped filenames. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {quoteShellLiteral, unverifiedConpty} from '../../app/utils/shell-literal';
import {insertDroppedPath} from '../../app/ui/session-input';
import {linuxForeground} from '../../app/utils/linux-foreground';

const ports = {platform: 'darwin', foregroundExecutable: linuxForeground, report: () => {}} as const;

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
    expect(insertDroppedPath(session, value, ports)).toBe(false);
  }
  session.pty.process = 'cmd.exe';
  for (const value of ['%USERNAME%', '!name!', 'a"b']) expect(insertDroppedPath(session, value, ports)).toBe(false);
  session.pty.process = 'editor';
  expect(insertDroppedPath(session, filename, ports)).toBe(false);
  expect(writes).toEqual([]);
});

test.skipIf(!Bun.which('pwsh'))(
  'submits the drop to nested PowerShell as one unchanged argument',
  () => {
    const command = ['function Read-Drop { ConvertTo-Json -Compress -InputObject $args }; Read-Drop '];
    const session = {shell: '/bin/bash', pty: {process: 'pwsh'}, write: (data: string) => command.push(data)};
    expect(insertDroppedPath(session, filename, ports)).toBe(true);
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command.join('')], {
      encoding: 'utf8',
      timeout: 15_000
    });
    expect(JSON.parse(output)).toEqual([filename]);
  },
  20_000
);

test('ConPTY refuses a final separator while preserving ordinary backslashes', () => {
  const reports: string[][] = [];
  expect(quoteShellLiteral('C:\\Temp\\', unverifiedConpty, (...args) => reports.push(args))).toBe('');
  expect(reports).toEqual([['unsupported-shell', 'unknown']]);
  expect(quoteShellLiteral(String.raw`C:\Temp\dir`, unverifiedConpty)).toBe(String.raw`"C:\Temp\dir"`);
});

test.skipIf(!Bun.which('bash'))('a nested Bash receives a single Windows argument and no UNC prefix is lost', () => {
  const writes: string[] = [];
  const session = {shell: 'pwsh.exe', pty: {process: 'bash'}, write: (value: string) => writes.push(value)};
  const windows = {...ports, platform: 'win32'} as const;
  const path = String.raw`C:\Work files\O'Brien.txt`;
  expect(insertDroppedPath(session, String.raw`\\server\share\file.txt`, windows)).toBe(false);
  expect(insertDroppedPath(session, path, windows)).toBe(true);
  expect(writes).toHaveLength(1);
  const output = execFileSync(
    'bash',
    ['--noprofile', '--norc', '-c', `set -- ${writes[0]}; printf '%s\\n' "$#" "$1"`],
    {encoding: 'utf8'}
  );
  expect(output).toBe(`1\n${path}\n`);
});
