/** @file Check URL drops across the renderer round trip and shell formatting. */
import {expect, test} from 'bun:test';
import {droppedInput} from '../../app/utils/dropped-url';
import {quoteShellLiteral} from '../../app/utils/shell-literal';

test('web drops request one literal argument in the receiving session', () => {
  const url = 'https://example.org/?a=1&b=$name;more';
  const input = droppedInput(url);
  expect(input).toEqual({uid: null, data: url, escaped: true});
  for (const shell of ['bash', 'pwsh', 'cmd.exe']) {
    expect(quoteShellLiteral(input?.data ?? '', shell)).toBe(shell === 'cmd.exe' ? `"${url}"` : `'${url}'`);
  }
});

test('rejects control characters before URL normalization and after file decoding', () => {
  for (const url of [
    'invalid',
    'about:blank',
    'http://example.org/\r',
    'https://example.org/\n',
    'http://example.org/\u001B',
    'file:///C:/a%0Ab'
  ]) {
    expect(droppedInput(url)).toBeUndefined();
  }
});

test('cmd declines input subject to expansion inside double quotes', () => {
  expect(quoteShellLiteral('https://example.org/%NAME%', 'cmd.exe')).toBe('');
  expect(quoteShellLiteral('https://example.org/!name!', 'cmd.exe')).toBe('');
  expect(quoteShellLiteral('https://example.org/a%20b', 'cmd.exe')).toBe('"https://example.org/a%20b"');
});
