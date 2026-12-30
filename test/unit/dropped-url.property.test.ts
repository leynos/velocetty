/**
 * @file Generate URL drops at the parser and quoting boundary without launching shells.
 * Real shell invocation cases live in dropped-url.test.ts and the nested PTY fixture.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {droppedInput} from '../../app/utils/dropped-url';
import {writesFor} from '../testUtils/dropped-url';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const options = {numRuns: fastCheckRunCount()};
const control = fc.oneof(
  fc.oneof(fc.integer({min: 0, max: 31}), fc.integer({min: 127, max: 159})).map((code) => String.fromCodePoint(code)),
  fc.constantFrom('\u2028', '\u2029')
);
const part = fc.string({unit: 'grapheme', maxLength: 24}).filter((text) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text));
const web = fc
  .tuple(fc.constantFrom('http', 'https'), part, fc.constantFrom("'", '&', '$', ';', '%', 'é', ' '), part)
  .map(([scheme, start, token, end]) => new URL(`${scheme}://example.org/a${start}${token}${end}`).href);

test('controls anywhere in web links prevent insertion before URL normalization', () => {
  fc.assert(
    fc.property(web, control, fc.nat(), (url, bad, offset) => {
      const at = offset % (url.length + 1);
      expect(droppedInput(url.slice(0, at) + bad + url.slice(at), 'linux')).toEqual({
        ok: false,
        reason: 'control-character'
      });
    }),
    options
  );
});

const escaped = part.map((text) => encodeURIComponent(text));
const invalid = fc.constantFrom('%', '%ZZ', '%F', '%C3%28', '%FF', '%E2%82');
test('invalid escapes and decoded controls reject file drops', () => {
  fc.assert(
    fc.property(escaped, invalid, control, escaped, (start, bad, code, end) => {
      const prefix = `file:///C:/a${start}`;
      expect(droppedInput(`${prefix}${bad}-${end}`, 'win32')).toEqual({ok: false, reason: 'invalid-encoding'});
      expect(droppedInput(`${prefix}${encodeURIComponent(code)}-${end}`, 'win32')).toEqual({
        ok: false,
        reason: 'control-character'
      });
    }),
    options
  );
});

test('serialized web links round-trip as one fresh POSIX or PowerShell argument', () => {
  fc.assert(
    fc.property(web, (url) => {
      const input = droppedInput(url, 'linux');
      if (!input.ok) throw new Error(input.reason);
      expect(input.data).toBe(url);
      for (const shell of ['bash', 'sh']) {
        const [literal] = writesFor(input.data, shell);
        const quote = String.raw`'\''`;
        expect(literal).toBe(`'${url.split("'").join(quote)}'`);
        expect(literal.slice(1, -1).replaceAll(quote, "'")).toBe(url);
      }
      const [ps] = writesFor(input.data, 'pwsh');
      expect(ps).toMatch(/^'(?:[^'‘’‚‛]|''|‘‘|’’|‚‚|‛‛)*'$/u);
      expect(ps.slice(1, -1).replaceAll(/(['‘’‚‛])\1/gu, '$1')).toBe(url);
    }),
    options
  );
});
