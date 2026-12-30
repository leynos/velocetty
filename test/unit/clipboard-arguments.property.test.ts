/**
 * @file Check the paste invariants of app/utils/clipboard-arguments.ts.
 *
 * Generated lists exercise ordered, all-or-nothing quoting. Generated changes
 * to a pending paste verify that only its original live destination can use it.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {quoteShellPaths, resolveFileArguments} from '../../app/utils/clipboard-arguments';
import type {ClipboardSnapshot} from '../../app/utils/clipboard-paths';
import type {DropSession} from '../../app/utils/foreground-shell';
import {literalResult, unverifiedConpty} from '../../app/utils/shell-quoting';

const control = fc.constantFrom('\0', '\x1F', '\x7F', '\u0085', '\u2028', '\u2029');
const fragment = fc.oneof(fc.string(), fc.constantFrom("'", '‘', '’', '‚', '‛', '"', '%', '!', '$', '`'));
const name = fc.array(fc.oneof(fragment, control), {maxLength: 5}).map((parts) => parts.join(''));
const shells = fc.constantFrom('bash', 'pwsh', 'cmd.exe', 'fish', unverifiedConpty);
test('each file list yields every argument or none', () => {
  fc.assert(
    fc.property(fc.array(name, {maxLength: 8}), shells, (paths, shell) => {
      const results = paths.map((path) => literalResult(path, shell));
      const literals = results.flatMap((item) => (item.kind === 'literal' ? [item.text] : []));
      const refused = paths.some((path) => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) || literals.length !== paths.length;
      const result = quoteShellPaths(paths, shell);
      if (refused) expect(result.kind).toBe('refused');
      else if (paths.length === 0) expect(result.kind).toBe('none');
      else expect(result).toEqual({kind: 'paths', text: literals.join(' ')});
    }),
    {numRuns: fastCheckRunCount()}
  );
});

const changes = fc.array(fc.constantFrom('replace', 'close', 'destroy'), {maxLength: 4});
const snapshot = fc.constantFrom<ClipboardSnapshot>(
  {kind: 'no-file-list', text: 'plain'},
  {kind: 'paths', paths: ['file']}
);

test('only the original live destination receives a pending paste', async () => {
  await fc.assert(
    fc.asyncProperty(snapshot, changes, changes, async (payload, before, after) => {
      const original = {shell: 'bash', pty: {process: 'bash', pid: 42}, write: () => {}};
      let current: DropSession | undefined = original;
      let live = true;
      const apply = (event: string) => {
        if (event === 'destroy') live = false;
        else current = event === 'close' ? undefined : {...original};
      };
      const read = Promise.withResolvers<ClipboardSnapshot>();
      const pending = resolveFileArguments(
        {
          read: () => read.promise,
          sessionFor: () => current,
          isLive: () => live,
          platform: 'linux',
          foregroundExecutable: () => 'bash'
        },
        'pane'
      );

      for (const event of before) apply(event);
      read.resolve(payload);
      // The awaiting resolver resumes in a microtask, after these synchronous changes.
      for (const event of after) apply(event);
      const result = await pending;
      const events = [...before, ...after];
      if (events.length === 0) {
        expect(result.kind).toBe(payload.kind === 'paths' ? 'paths' : 'text');
      } else {
        const reason = events.includes('destroy') ? 'destroyed-window' : 'changed-session';
        expect(result).toEqual({kind: 'refused', reason, shell: 'unknown'});
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
