/** @file Verify the shell grammar used for dropped filenames. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {quoteShellLiteral} from '../../app/utils/shell-literal';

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
