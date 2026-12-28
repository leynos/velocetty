/**
 * @file Check the observation limits of readClipboardSnapshot in app/utils/clipboard-paths.ts.
 *
 * Electron enumerates types separately from payload access. Generated reads
 * model the three inventories and two selected payloads used by the IPC reader.
 */
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {readClipboardSnapshot, type ClipboardItemPort, type ClipboardSnapshot} from '../../app/utils/clipboard-paths';

const files = 'text/uri-list';
const plain = 'text/plain';
const state = fc.record({
  format: fc.constantFrom('files', 'mixed', 'text'),
  reverse: fc.boolean(),
  text: fc.string({maxLength: 8}),
  paths: fc.array(
    fc.integer({min: 0, max: 4}).map((id) => path.join(tmpdir(), `file ${id}`)),
    {minLength: 1, maxLength: 4}
  ),
  malformed: fc.boolean()
});
type State = typeof state extends fc.Arbitrary<infer Value> ? Value : never;

function item(value: State): ClipboardItemPort {
  const types = value.format === 'mixed' ? [files, plain] : [value.format === 'files' ? files : plain];
  const urls = value.paths.map((file) => pathToFileURL(file).href);
  if (value.malformed) urls.push('not a URI');
  return {
    types: value.reverse ? types.toReversed() : types,
    getType: async (type) => (type === files ? urls.join('\r\n') : value.text)
  };
}

function samePaths(first: State, second: State) {
  return (
    !second.malformed &&
    first.paths.length === second.paths.length &&
    first.paths.every((file, index) => file === second.paths[index])
  );
}

function expected(first: State, second: State, final: State): ClipboardSnapshot {
  if (first.format !== 'text' && first.malformed) return {kind: 'invalid-list'};
  const changed: ClipboardSnapshot = {kind: 'clipboard-changed'};
  if (first.format !== second.format || first.format !== final.format) return changed;
  if (first.format === 'text') {
    return first.text === second.text ? {kind: 'no-file-list', text: first.text} : changed;
  }
  return samePaths(first, second) ? {kind: 'paths', paths: first.paths} : changed;
}

test('rejects malformed initial lists and changes to any observed inventory or selected value', async () => {
  await fc.assert(
    fc.asyncProperty(state, fc.option(state, {freq: 2}), fc.option(state, {freq: 2}), async (first, next, last) => {
      const second = next ?? {...first, reverse: !first.reverse};
      // Only the inventory is observed on the last read. A payload-only
      // change at that point cannot invalidate the two values already read.
      const final = last ?? second;
      const observations = [first, second, final];
      const read = async () => {
        const value = observations.shift();
        if (!value) throw new Error('unexpected fourth observation');
        return [item(value)];
      };
      expect(await readClipboardSnapshot({read})).toEqual(expected(first, second, final));
    }),
    {numRuns: fastCheckRunCount()}
  );
});
