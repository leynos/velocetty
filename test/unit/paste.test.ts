/** @file Verifies shell formatting of clipboard file paths for terminal paste. */
import {describe, expect, test} from 'bun:test';

import {quoteShellPaths} from '../../app/utils/clipboard-arguments';
import {shouldInterceptFilePaste} from '../../lib/utils/paste';

describe('shouldInterceptFilePaste', () => {
  test('intercepts paste on platforms with a native file-list clipboard format', () => {
    expect(shouldInterceptFilePaste('darwin')).toBe(true);
    expect(shouldInterceptFilePaste('win32')).toBe(true);
  });

  test('leaves paste alone where the clipboard already yields paths as text', () => {
    expect(shouldInterceptFilePaste('linux')).toBe(false);
  });

  test('uses the preload platform when the terminal supplies no override', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'velocetty');
    try {
      for (const [platform, intercept] of [
        ['darwin', true],
        ['win32', true],
        ['linux', false]
      ] as const) {
        Reflect.set(globalThis, 'velocetty', {platform});
        expect(shouldInterceptFilePaste()).toBe(intercept);
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, 'velocetty', previous);
      else Reflect.deleteProperty(globalThis, 'velocetty');
    }
  });
});

describe('quoteShellPaths', () => {
  test('quotes each path so spaces survive POSIX shell word splitting', () => {
    expect(quoteShellPaths(['/tmp/a b.txt', '/tmp/c.txt'], 'bash')).toEqual({
      kind: 'paths',
      text: "'/tmp/a b.txt' '/tmp/c.txt'"
    });
  });

  test('escapes embedded single quotes for POSIX shells', () => {
    expect(quoteShellPaths(["/tmp/it's.txt"], 'bash')).toEqual({kind: 'paths', text: String.raw`'/tmp/it'\''s.txt'`});
  });

  test('uses double quotes for cmd.exe, where single quotes are literal', () => {
    expect(quoteShellPaths([String.raw`C:\a b.txt`, String.raw`C:\c.txt`], 'cmd.exe')).toEqual({
      kind: 'paths',
      text: String.raw`"C:\a b.txt" "C:\c.txt"`
    });
  });

  test('keeps an embedded single quote literal for cmd.exe', () => {
    expect(quoteShellPaths([String.raw`C:\it's.txt`], 'cmd.exe')).toEqual({
      kind: 'paths',
      text: String.raw`"C:\it's.txt"`
    });
  });

  test('reports no payload for an empty list', () => {
    expect(quoteShellPaths([], 'bash')).toEqual({kind: 'none'});
  });
});

test('PowerShell keeps interpolation characters literal across multiple paths', () => {
  expect(quoteShellPaths(['$name `one', "O'Brien"], 'pwsh.exe')).toEqual({
    kind: 'paths',
    text: "'$name `one' 'O''Brien'"
  });
});

test('declines the whole file list if any path contains a terminal control', () => {
  expect(quoteShellPaths(['plain', 'line\nbreak'], 'bash')).toMatchObject({kind: 'refused'});
});

test('a single refused literal prevents the entire paste', () => {
  expect(quoteShellPaths(['plain', 'x%y'], 'cmd.exe')).toMatchObject({kind: 'refused'});
  expect(quoteShellPaths(['plain'], 'fish')).toMatchObject({kind: 'refused'});
});
