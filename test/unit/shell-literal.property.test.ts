/** @file Check literal round trips and refusal rules independently of installed shells. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {insertDroppedPath} from '../../app/ui/session-input';
import {quoteShellLiteral, unverifiedConpty} from '../../app/utils/shell-literal';

const safeText = fc.string({unit: 'binary'}).filter((text) => !/\p{Cc}/u.test(text));
const names = fc
  .array(fc.oneof(safeText, fc.constantFrom("'", '‘', '’', '‚', '‛', '"', '%', '!')))
  .map((parts) => parts.join(''));
const options = {numRuns: fastCheckRunCount()};
const ignore = () => {};

test('PowerShell and POSIX literal delimiters round-trip without changing the path', () => {
  fc.assert(
    fc.property(names, (value) => {
      const ps = quoteShellLiteral(value, 'pwsh');
      expect(ps).toMatch(/^'(?:[^'‘’‚‛]|''|‘‘|’’|‚‚|‛‛)*'$/u);
      expect(ps.slice(1, -1).replaceAll(/(['‘’‚‛])\1/gu, '$1')).toBe(value);
      const sh = quoteShellLiteral(value, 'sh');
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
        expect(quoteShellLiteral(value, shell, ignore)).toBe('');
      }
    }),
    options
  );
});

test('cmd accepts only unambiguous double-quoted names', () => {
  fc.assert(
    fc.property(names, (value) => {
      const refused = ['!', '%', '"'].some((symbol) => value.includes(symbol));
      expect(quoteShellLiteral(value, 'cmd', ignore)).toBe(refused ? '' : `"${value}"`);
    }),
    options
  );
});

test('ConPTY writes only one unchanged double-quoted argument or nothing', () => {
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
      const literal = quoteShellLiteral(value, unverifiedConpty, ignore);
      const writes: string[] = [];
      const session = {shell: 'pwsh', pty: {process: 'bash'}, write: (data: string) => writes.push(data)};
      const wrote = insertDroppedPath(session, value, {
        platform: 'win32',
        report: ignore,
        foregroundExecutable: () => {
          throw new Error('Unexpected lookup');
        }
      });
      expect(wrote).toBe(Boolean(literal));
      expect(writes).toEqual(literal ? [literal] : []);
      if (literal) {
        expect(literal).toBe(`"${value}"`);
        expect(value).not.toMatch(/["%!$`^&|<>;\p{Cc}]|\\\\|\\$/u);
      }
    }),
    options
  );
});
