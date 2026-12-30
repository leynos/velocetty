/** @file Check literal round trips and refusal rules independently of installed shells. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {insertDroppedPath} from '../../app/ui/session-input';
import {literalResult, unverifiedForeground} from '../../app/utils/shell-quoting';

const safeText = fc.string({unit: 'binary'}).filter((text) => !/\p{Cc}/u.test(text));
const names = fc
  .array(fc.oneof(safeText, fc.constantFrom("'", '‘', '’', '‚', '‛', '"', '%', '!')))
  .map((parts) => parts.join(''));
const options = {numRuns: fastCheckRunCount()};
const ignore = () => {};
const unverifiedPlatforms: NodeJS.Platform[] = ['darwin', 'win32'];
const restrictedCharacter = fc.constantFrom(
  'A',
  'z',
  '0',
  'é',
  'δ',
  '\u0301',
  ' ',
  '_',
  '.',
  ':',
  '/',
  "'",
  '‘',
  '’',
  '‚',
  '‛',
  '(',
  ')',
  '-'
);
const restrictedBackslash = fc.tuple(fc.constant('\\'), restrictedCharacter).map(([slash, next]) => slash + next);
const supportedRestrictedPath = fc
  .array(fc.oneof(restrictedCharacter, restrictedBackslash), {minLength: 1, maxLength: 40})
  .map((parts) => parts.join(''));

test('PowerShell and POSIX literal delimiters round-trip without changing the path', () => {
  fc.assert(
    fc.property(names, (value) => {
      const powershell = literalResult(value, 'pwsh');
      if (powershell.kind === 'refused') throw new Error(powershell.reason);
      const ps = powershell.text;
      expect(ps).toMatch(/^'(?:[^'‘’‚‛]|''|‘‘|’’|‚‚|‛‛)*'$/u);
      expect(ps.slice(1, -1).replaceAll(/(['‘’‚‛])\1/gu, '$1')).toBe(value);
      const posix = literalResult(value, 'sh');
      if (posix.kind === 'refused') throw new Error(posix.reason);
      const sh = posix.text;
      const apostrophe = String.raw`'\''`;
      expect(sh).toBe(`'${value.split("'").join(apostrophe)}'`);
      expect(sh.slice(1, -1).replaceAll(apostrophe, "'")).toBe(value);
    }),
    options
  );
});

test('every supported family refuses Unicode controls anywhere in the path', () => {
  const code = fc.oneof(fc.integer({min: 0, max: 31}), fc.integer({min: 127, max: 159}));
  fc.assert(
    fc.property(names, code, names, (start, control, end) => {
      const value = start + String.fromCodePoint(control) + end;
      for (const shell of ['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'powershell', 'pwsh', 'cmd.exe']) {
        expect(literalResult(value, shell)).toMatchObject({kind: 'refused', reason: 'control-character'});
      }
    }),
    options
  );
});

test('cmd accepts only unambiguous double-quoted names', () => {
  fc.assert(
    fc.property(names, (value) => {
      const refused = ['!', '%', '"'].some((symbol) => value.includes(symbol));
      expect(literalResult(value, 'cmd')).toEqual(
        refused ? {kind: 'refused', reason: 'cmd-expansion', shell: 'cmd'} : {kind: 'literal', text: `"${value}"`}
      );
    }),
    options
  );
});

test.each(unverifiedPlatforms)('%s writes only one unchanged double-quoted argument or nothing', (platform) => {
  const parts = fc.constantFrom(
    'Name',
    ' ',
    'O’Brien',
    'é',
    '\\',
    String.raw`\\`,
    '"',
    '%',
    '!',
    '$',
    '`',
    '^',
    '&',
    '|',
    '<',
    '>',
    ';',
    '\n'
  );
  const values = fc.oneof(
    names,
    fc.array(parts).map((items) => items.join(''))
  );
  fc.assert(
    fc.property(values, (value) => {
      const result = literalResult(value, unverifiedForeground);
      const writes: string[] = [];
      const session = {shell: 'pwsh', pty: {process: 'bash'}, write: (data: string) => writes.push(data)};
      const wrote = insertDroppedPath(session, value, {
        platform,
        report: ignore,
        foregroundExecutable: () => {
          throw new Error('Unexpected lookup');
        }
      });
      expect(wrote).toBe(result.kind === 'literal');
      expect(writes).toEqual(result.kind === 'literal' ? [result.text] : []);
      if (result.kind === 'literal') {
        expect(result.text).toBe(`"${value}"`);
        expect(value).not.toMatch(/["%!$`^&|<>;\p{Cc}]|\\\\|\\$/u);
      }
    }),
    options
  );
});

test.each(
  unverifiedPlatforms
)('%s accepts generated safe filenames independently of the quoting result', (platform) => {
  fc.assert(
    fc.property(supportedRestrictedPath, (value) => {
      const writes: string[] = [];
      const session = {shell: 'pwsh', pty: {process: 'bash'}, write: (data: string) => writes.push(data)};
      const ports = {
        platform,
        report: ignore,
        foregroundExecutable: () => {
          throw new Error('Unexpected lookup');
        }
      } as const;
      const expected = `"${value}"`;
      expect(literalResult(value, unverifiedForeground)).toEqual({kind: 'literal', text: expected});
      expect(insertDroppedPath(session, value, ports)).toBe(true);
      expect(writes).toEqual([expected]);
    }),
    options
  );
});
