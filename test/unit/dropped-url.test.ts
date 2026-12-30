/**
 * @file Exercise dropped-url.ts validation and session-input.ts shell insertion.
 * Compare literal arguments at a fresh boundary using installed shells where available.
 */
import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

import {droppedInput} from '../../app/utils/dropped-url';
import {writesFor} from '../testUtils/dropped-url';

const url = "https://example.org/O'Brien?a=1&b=$name;more";

test('web drops request quoting for the receiving session', () => {
  expect(droppedInput(url, 'darwin')).toEqual({ok: true, data: url});
  expect(writesFor(url, 'bash')).toEqual([String.raw`'https://example.org/O'\''Brien?a=1&b=$name;more'`]);
  expect(writesFor(url, 'pwsh')).toEqual(["'https://example.org/O''Brien?a=1&b=$name;more'"]);
  expect(writesFor(url, 'cmd.exe')).toEqual([`"${url}"`]);
  expect(writesFor('http://example.org/', 'sh')).toEqual(["'http://example.org/'"]);
  expect(writesFor(url, 'editor')).toEqual([]);
});

for (const shell of ['bash', 'sh', 'dash', 'zsh', 'ksh', 'ash']) {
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

test('refusals expose a fixed reason without including the original input', () => {
  for (const [value, reason] of [
    ['invalid', 'malformed-url'],
    ['https://[broken', 'malformed-url'],
    ['about:blank', 'unsupported-scheme'],
    ['http://example.org/\r', 'control-character'],
    ['https://example.org/\n', 'control-character'],
    ['http://example.org/\u001B', 'control-character'],
    ['https://example.org/\u009B', 'control-character'],
    ['https://example.org/\u2028', 'control-character'],
    ['file:///C:/a%0Ab', 'control-character'],
    ['file:///C:/bad%FF', 'invalid-encoding'],
    ['file:///C:/bad%C3%28', 'invalid-encoding'],
    ['file:///C:/bad%E2%82', 'invalid-encoding'],
    ['file:///C:/bad%ZZ', 'invalid-encoding'],
    ['file:///C:/bad%', 'invalid-encoding'],
    ['file:///C:/a%E2%80%A9b', 'control-character']
  ] as const) {
    expect(droppedInput(value, 'linux')).toEqual({ok: false, reason});
  }
});

test('the receiving platform determines native path separators and drive syntax', () => {
  const file = 'file:///C:/two%20words';
  expect(droppedInput(file, 'win32')).toEqual({ok: true, data: 'C:\\two words'});
  expect(droppedInput(file, 'linux')).toEqual({ok: true, data: '/C:/two words'});
});

test('strict decoding precedes even a Windows converter that replaces malformed input', () => {
  const conversions: string[] = [];
  const convert = (parsed: URL, options: {windows: boolean}) => {
    expect(options.windows).toBe(true);
    conversions.push(parsed.pathname);
    return 'C:\\\uFFFD';
  };
  expect(droppedInput('file:///C:/%FF', 'win32', convert)).toEqual({ok: false, reason: 'invalid-encoding'});
  expect(droppedInput('file:///C:/%EF%BF%BD', 'win32', convert)).toEqual({ok: true, data: 'C:\\\uFFFD'});
  expect(conversions).toEqual(['/C:/%EF%BF%BD']);
});

test('a converter cannot introduce controls, and unexpected failures propagate', () => {
  const file = 'file:///C:/valid';
  expect(droppedInput(file, 'win32', () => 'converted\r')).toEqual({ok: false, reason: 'control-character'});
  expect(
    droppedInput(file, 'win32', () => {
      throw new TypeError('invalid native path');
    })
  ).toEqual({ok: false, reason: 'malformed-url'});
  expect(() =>
    droppedInput(file, 'win32', () => {
      throw new Error('unexpected failure');
    })
  ).toThrow('unexpected failure');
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
    expect(droppedInput(`file:///C:/${encoded}`, process.platform)).toEqual({ok: true, data: root + name});
  }
});
