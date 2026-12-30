/** @file Verify the shell grammar used for dropped filenames. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {literalResult, unverifiedForeground} from '../../app/utils/shell-quoting';
import {insertDroppedPath} from '../../app/ui/session-input';

const verifiedPorts = (executable: () => string) => ({
  platform: 'linux' as const,
  foregroundExecutable: (pid: number) => {
    if (pid !== 42) throw new Error('Unexpected PTY');
    return executable();
  },
  report: () => {}
});

const filename = "Archive O'Brien ‘a’ ‚b‛ $name `end";
test('selects the session shell independently of the host', () => {
  for (const shell of ['pwsh', 'pwsh.exe', String.raw`C:\Windows\PowerShell.EXE`]) {
    expect(literalResult(filename, shell)).toEqual({
      kind: 'literal',
      text: "'Archive O''Brien ‘‘a’’ ‚‚b‛‛ $name `end'"
    });
  }
  expect(literalResult("a'b", '/bin/sh')).toEqual({kind: 'literal', text: String.raw`'a'\''b'`});
  expect(literalResult('a b', 'CMD.EXE')).toEqual({kind: 'literal', text: '"a b"'});
});

test.skipIf(!Bun.which('pwsh'))(
  'PowerShell reads one unchanged path',
  () => {
    const result = literalResult(filename, 'pwsh');
    if (result.kind === 'refused') throw new Error(result.reason);
    const literal = result.text;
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
  const session = {shell: 'bash', pty: {process: 'bash', pid: 42}, write: (data: string) => writes.push(data)};
  let executable = 'pwsh';
  const ports = verifiedPorts(() => executable);
  for (const value of ['a\rb', 'a\nb', 'a\x03b', 'a\x1Bb', 'a\u009Bb']) {
    expect(insertDroppedPath(session, value, ports)).toBe(false);
  }
  executable = 'cmd.exe';
  for (const value of ['%USERNAME%', '!name!', 'a"b']) expect(insertDroppedPath(session, value, ports)).toBe(false);
  executable = 'editor';
  expect(insertDroppedPath(session, filename, ports)).toBe(false);
  expect(writes).toEqual([]);
});

test.skipIf(!Bun.which('pwsh'))(
  'submits the drop to nested PowerShell as one unchanged argument',
  () => {
    const command = ['function Read-Drop { ConvertTo-Json -Compress -InputObject $args }; Read-Drop '];
    const session = {shell: '/bin/bash', pty: {process: 'bash', pid: 42}, write: (data: string) => command.push(data)};
    expect(
      insertDroppedPath(
        session,
        filename,
        verifiedPorts(() => 'pwsh')
      )
    ).toBe(true);
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command.join('')], {
      encoding: 'utf8',
      timeout: 15_000
    });
    expect(JSON.parse(output)).toEqual([filename]);
  },
  20_000
);

test('the quoting query returns literal text or a bounded refusal', () => {
  expect(literalResult("O'Brien", 'pwsh')).toEqual({kind: 'literal', text: "'O''Brien'"});
  expect(literalResult('private%', 'cmd.exe')).toEqual({kind: 'refused', reason: 'cmd-expansion', shell: 'cmd'});
  expect(literalResult('private', '/unknown/command')).toEqual({
    kind: 'refused',
    reason: 'unsupported-shell',
    shell: 'unknown'
  });
});

test('ConPTY refuses a final separator while preserving ordinary backslashes', () => {
  expect(literalResult('C:\\Temp\\', unverifiedForeground)).toEqual({
    kind: 'refused',
    reason: 'unsupported-shell',
    shell: 'unknown'
  });
  expect(literalResult(String.raw`C:\Temp\dir`, unverifiedForeground)).toEqual({
    kind: 'literal',
    text: String.raw`"C:\Temp\dir"`
  });
});

test.skipIf(!Bun.which('bash'))('a nested Bash receives a single Windows argument and no UNC prefix is lost', () => {
  const writes: string[] = [];
  const session = {shell: 'pwsh.exe', pty: {process: 'bash'}, write: (value: string) => writes.push(value)};
  const windows = {...verifiedPorts(() => 'bash'), platform: 'win32'} as const;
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
