/** @file Exercise publisher collisions and competing first writes through the file adapter. */
import {afterEach, expect, test} from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import {createFileKeybindingsStore} from '../../app/config/keybindings-store';
import {createTemporaryOwnerResolver, temporarySiblingName} from '../../app/config/keybindings-temporary-owner';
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

// Each example flushes a real file. Windows CI can take over 8 s for 200 examples.
const publicationTimeoutMs = Math.max(5000, options.numRuns * 100);
for (const stage of ['after read', 'during flush', 'before link', 'uncontested']) {
  test(
    'createIfAbsent preserves the winning bytes ' + stage,
    () => {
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
    },
    publicationTimeoutMs
  );
}

test('a delayed cleanup cannot unlink the next publisher after PID reuse', () => {
  const root = createWorkspace();
  const filePath = targetPathIn(root);
  const stale = path.join(root, TEMPORARY_PREFIX + process.pid + '.1.tmp');
  fs.writeFileSync(stale, 'abandoned');
  const cleanup = {filePath, isProcessRunning: () => false};
  let resumed = false;
  let published = false;
  // Pause A after the dead PID probe. B removes the sibling and the new
  // publisher reuses the PID before A's unlink reaches the filesystem.
  const first = createFileKeybindingsStore({
    ...cleanup,
    fs: {
      ...realFileSystem(),
      unlinkSync(candidate) {
        expect(candidate).toBe(stale);
        createFileKeybindingsStore(cleanup).removeStaleTemporaryFiles();
        expect(fs.existsSync(stale)).toBe(false);
        const publisher = createFileKeybindingsStore({
          filePath,
          fs: {
            ...realFileSystem(),
            fsyncSync(fd) {
              fs.fsyncSync(fd);
              fs.rmSync(candidate, {force: true});
              resumed = true;
            }
          }
        });
        published = publisher.createIfAbsent('seed').kind === 'written';
      }
    }
  });
  first.removeStaleTemporaryFiles();
  expect(resumed).toBe(true);
  expect(published).toBe(true);
  expect(fs.readFileSync(filePath, 'utf8')).toBe('seed');
  expect(temporaryNames(root)).toEqual([]);
});

test('cleanup recognizes both sibling formats and preserves malformed names', () => {
  const root = createWorkspace();
  const filePath = targetPathIn(root);
  const current = temporarySiblingName(path.basename(filePath));
  const legacy = TEMPORARY_PREFIX + process.pid + '.1.tmp';
  const unknown = TEMPORARY_PREFIX + process.pid + '.v2-short.tmp';
  for (const name of [legacy, current, unknown]) fs.writeFileSync(path.join(root, name), 'pending');
  createFileKeybindingsStore({filePath, isProcessRunning: () => false}).removeStaleTemporaryFiles();
  expect(temporaryNames(root)).toEqual([unknown]);
});
