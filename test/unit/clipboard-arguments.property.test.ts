/** @file Verify that file lists preserve order and never yield partial arguments. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {quoteShellPaths} from '../../app/utils/clipboard-arguments';
import {quoteShellLiteral, unverifiedConpty} from '../../app/utils/shell-quoting';

const control = fc.constantFrom('\0', '\x1F', '\x7F', '\u0085', '\u2028', '\u2029');
const fragment = fc.oneof(fc.string(), fc.constantFrom("'", '‘', '’', '‚', '‛', '"', '%', '!', '$', '`'));
const name = fc.array(fc.oneof(fragment, control), {maxLength: 5}).map((parts) => parts.join(''));
const shells = fc.constantFrom('bash', 'pwsh', 'cmd.exe', 'fish', unverifiedConpty);
test('each file list yields every argument or none', () => {
  fc.assert(
    fc.property(fc.array(name, {maxLength: 8}), shells, (paths, shell) => {
      const literals = paths.map((path) => quoteShellLiteral(path, shell));
      const refused = paths.some((path) => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) || literals.includes('');
      const result = quoteShellPaths(paths, shell);
      if (refused) expect(result.kind).toBe('refused');
      else if (paths.length === 0) expect(result.kind).toBe('none');
      else expect(result).toEqual({kind: 'paths', text: literals.join(' ')});
    }),
    {numRuns: fastCheckRunCount()}
  );
});
