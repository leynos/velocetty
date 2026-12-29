/**
 * @file Encode filenames and import specifiers for check-package-boundaries.mjs.
 * Reserve the field separator and the opening parenthesis of the optional reason.
 */

/** Example: diagnosticField('a:b') returns a visible Unicode escape between a and b. */
export function diagnosticField(value: string): string {
  return value.replaceAll(
    /[\\:\p{Cs}\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?<= )\(/gu,
    (character) => (character === '\\' ? String.raw`\\` : `\\u{${character.codePointAt(0)?.toString(16)}}`)
  );
}
