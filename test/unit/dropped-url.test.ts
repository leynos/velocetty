/** @file Verify URL drops request quoting and reach the foreground shell as one literal. */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {droppedInput} from '../../app/utils/dropped-url';
import {insertDroppedPath} from '../../app/ui/session-input';

const url = "https://example.org/O'Brien?a=1&b=$name;more";

function writesFor(value: string, foreground: string) {
  const writes: string[] = [];
  const session = {shell: 'bash', pty: {process: foreground}, write: (data: string) => writes.push(data)};
  const input = droppedInput(value);
  if (input?.escaped)
    insertDroppedPath(session, input.data, {
      platform: 'darwin',
      foregroundExecutable: () => foreground,
      report: () => {}
    });
  return writes;
}

test('web drops request quoting for the receiving session', () => {
  expect(droppedInput(url)).toEqual({uid: null, data: url, escaped: true});
  expect(writesFor(url, 'bash')).toEqual([String.raw`'https://example.org/O'\''Brien?a=1&b=$name;more'`]);
  expect(writesFor(url, 'pwsh')).toEqual(["'https://example.org/O''Brien?a=1&b=$name;more'"]);
  expect(writesFor(url, 'cmd.exe')).toEqual([`"${url}"`]);
  expect(writesFor('http://example.org/', 'sh')).toEqual(["'http://example.org/'"]);
  expect(writesFor(url, 'editor')).toEqual([]);
});

for (const shell of ['bash', 'sh', 'dash']) {
  test.skipIf(!Bun.which(shell))(`${shell} receives a single unchanged URL at a fresh argument boundary`, () => {
    const [literal] = writesFor(url, shell);
    expect(literal).toBeDefined();
    const command = `set -- ${literal}; printf '%s\\n' "$#" "$@"`;
    const output = execFileSync(shell, ['-c', command], {encoding: 'utf8', timeout: 5000});
    expect(output).toBe(`1\n${url}\n`);
  });
}

test.skipIf(!Bun.which('pwsh'))(
  'nested PowerShell receives a single unchanged URL',
  () => {
    const [literal] = writesFor(url, 'pwsh');
    const command = `function Read-Drop { ConvertTo-Json -Compress -InputObject $args }; Read-Drop ${literal}`;
    const output = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8',
      timeout: 15_000
    });
    expect(JSON.parse(output)).toEqual([url]);
  },
  20_000
);

test('rejects controls before URL normalization and after file decoding', () => {
  for (const value of [
    'invalid',
    'about:blank',
    'http://example.org/\r',
    'https://example.org/\n',
    'http://example.org/\u001B',
    'https://example.org/\u009B',
    'https://example.org/\u2028',
    'file:///C:/a%0Ab',
    'file:///C:/bad%FF',
    'file:///C:/bad%C3%28',
    'file:///C:/bad%E2%82',
    'file:///C:/bad%ZZ',
    'file:///C:/bad%',
    'file:///C:/a%E2%80%A9b'
  ]) {
    expect(droppedInput(value)).toBeUndefined();
  }
});

test('cmd declines percent escapes as well as expansion syntax', () => {
  for (const path of ['%NAME%', '!name!', 'a%20b']) {
    expect(writesFor(`https://example.org/${path}`, 'cmd.exe')).toEqual([]);
  }
});

test('valid replacement characters and literal percent escapes survive one file URL conversion', () => {
  const root = fileURLToPath('file:///C:/');
  for (const [encoded, name] of [
    ['%EF%BF%BD', '\uFFFD'],
    ['%25FF', '%FF'],
    ['%250A', '%0A']
  ] as const) {
    expect(droppedInput(`file:///C:/${encoded}`)).toEqual({uid: null, data: root + name, escaped: true});
  }
});
