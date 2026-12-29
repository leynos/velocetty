/**
 * @file Check the diagnostic field encoding used by check-package-boundaries.mjs.
 * Decode independently to detect collisions even when both inputs contain escapes.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {diagnosticField} from '../../scripts/boundary-diagnostic';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const special = fc.constantFrom(
  '\n',
  '\r',
  '\u001B',
  '\u034F',
  '\u2028',
  '\u2029',
  '\u2066',
  '\\',
  ': ',
  ' (',
  '\uD800',
  '\uDFFF',
  String.raw`\u{a}`
);
const field = fc.array(fc.oneof(special, fc.string({unit: 'grapheme', maxLength: 8}))).map((parts) => parts.join(''));

function decode(value: string) {
  return value.replaceAll(/\\(?:\\|u\{([0-9a-f]+)\})/gu, (_token, hex: string | undefined) =>
    hex === undefined ? '\\' : String.fromCodePoint(Number.parseInt(hex, 16))
  );
}

test('diagnostic fields are visible, distinct and reversible', () => {
  expect(diagnosticField('a (b')).toBe(String.raw`a \u{28}b`);
  fc.assert(
    fc.property(field, field, (left, right) => {
      const encoded = diagnosticField(left);
      expect(encoded).not.toMatch(/[\p{Cs}\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}:]/u);
      expect(encoded).not.toContain('\n');
      expect(decode(Buffer.from(encoded).toString('utf8'))).toBe(left);
      expect(encoded === diagnosticField(right)).toBe(left === right);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
