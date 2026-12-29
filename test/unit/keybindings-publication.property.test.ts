/** @file Exercise publisher collisions and competing first writes through the file adapter. */
import {afterEach, expect, test} from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import {createFileKeybindingsStore} from '../../app/config/keybindings-store';
import {createTemporaryOwnerResolver} from '../../app/config/keybindings-temporary-owner';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {
  cleanupWorkspaces,
  createWorkspace,
  realFileSystem,
  targetPathIn,
  temporaryNames,
  TEMPORARY_PREFIX
} from '../testUtils/keybindings-store-harness';

afterEach(cleanupWorkspaces);
const options = {numRuns: fastCheckRunCount(), seed: 270};

test('a reused publisher ID cannot block creation or lose the previous temporary file', () => {
  const root = createWorkspace();
  const filePath = targetPathIn(root);
  const name = TEMPORARY_PREFIX + process.pid + '.1.tmp';
  const occupied = path.join(root, name);
  fs.writeFileSync(occupied, 'pending');
  const store = createFileKeybindingsStore({filePath});
  store.removeStaleTemporaryFiles();
  expect(store.createIfAbsent('new')).toEqual({kind: 'written'});
  expect(fs.readFileSync(filePath, 'utf8')).toBe('new');
  expect(fs.readFileSync(occupied, 'utf8')).toBe('pending');
  expect(temporaryNames(root)).toEqual([name]);
});

test('only a complete temporary filename identifies a publisher', () => {
  const resolve = createTemporaryOwnerResolver('.keys.');
  const names = fc.oneof(
    fc.string(),
    fc.integer({min: 0, max: 65_535}).map((pid) => `.keys.${pid}.1.tmp`)
  );
  fc.assert(
    fc.property(names, (name) => {
      const owner = resolve(name);
      const matched = /^\.keys\.(\d+)\.\d+\.tmp$/.exec(name);
      const pid = Number(matched?.[1]);
      expect(owner !== null).toBe(Number.isSafeInteger(pid) && pid > 0);
      if (!owner) return;
      let running = true;
      try {
        process.kill(pid, 0);
      } catch (error) {
        running = !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
      }
      expect(owner.isRunning()).toBe(running);
    }),
    options
  );
});

for (const stage of ['after read', 'during flush', 'before link', 'uncontested']) {
  test('createIfAbsent preserves the winning bytes ' + stage, () => {
    fc.assert(
      fc.property(fc.string(), (content) => {
        const root = createWorkspace();
        const filePath = targetPathIn(root);
        const compete = (point: string) => {
          if (stage === point) fs.writeFileSync(filePath, content, {flag: 'wx'});
        };
        const store = createFileKeybindingsStore({
          filePath,
          fs: {
            ...realFileSystem(),
            fsyncSync(fd) {
              compete('during flush');
              fs.fsyncSync(fd);
            },
            linkSync(from, to) {
              compete('before link');
              fs.linkSync(from, to);
            }
          }
        });
        store.read();
        compete('after read');
        const won = stage === 'uncontested';
        expect(store.createIfAbsent('seed')).toEqual({kind: won ? 'written' : 'existing'});
        expect(fs.readFileSync(filePath, 'utf8')).toBe(won ? 'seed' : content);
        expect(temporaryNames(root)).toEqual([]);
      }),
      options
    );
  });
}
