/** @file Regression coverage for atomic keybindings bootstrap publication. */
import {afterEach, describe, expect, mock, test} from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';

import {createKeybindingsService} from '../../app/config/keybindings';
import {keybindingsCodec, serializeKeybindings} from '../../app/config/keybindings-codec';
import type {KeybindingsNotice, KeybindingsStore} from '../../app/config/keybindings-ports';
import {createFileKeybindingsStore} from '../../app/config/keybindings-store';
import {createMemoryKeybindingsStore} from '../testUtils/memory-keybindings-store';
import {
  cleanupWorkspaces,
  createWorkspace,
  errorWithCode,
  realFileSystem,
  targetPathIn,
  temporaryNames
} from '../testUtils/keybindings-store-harness';

afterEach(cleanupWorkspaces);

const LEGACY_KEYMAPS = {'window:new': 'ctrl+n'};
const USER_KEYMAPS = {'window:close': 'ctrl+w'};
const USER_TEXT = serializeKeybindings(USER_KEYMAPS);

describe('createIfAbsent file adapter', () => {
  test('publishes complete bytes once and preserves an existing file', () => {
    const workspace = createWorkspace();
    const filePath = targetPathIn(workspace);
    const store = createFileKeybindingsStore({filePath});

    expect(store.createIfAbsent('{}')).toEqual({kind: 'written'});
    expect(store.createIfAbsent(USER_TEXT)).toEqual({kind: 'existing'});
    expect(fs.readFileSync(filePath, 'utf8')).toBe('{}');
    expect(temporaryNames(workspace)).toEqual([]);
  });

  test('keeps content created between temporary write and publication', () => {
    const workspace = createWorkspace();
    const filePath = targetPathIn(workspace);
    const store = createFileKeybindingsStore({
      filePath,
      fs: {
        ...realFileSystem(),
        linkSync: (temporary, target) => {
          fs.writeFileSync(filePath, USER_TEXT);
          return fs.linkSync(temporary, target);
        }
      }
    });

    expect(store.createIfAbsent(serializeKeybindings(LEGACY_KEYMAPS))).toEqual({kind: 'existing'});
    expect(fs.readFileSync(filePath, 'utf8')).toBe(USER_TEXT);
    expect(temporaryNames(workspace)).toEqual([]);
  });

  test('fails closed and removes the temporary file when publication fails', () => {
    const workspace = createWorkspace();
    const filePath = targetPathIn(workspace);
    const warn = mock(() => {});
    const store = createFileKeybindingsStore({
      filePath,
      fs: {
        ...realFileSystem(),
        linkSync: () => {
          throw errorWithCode('EACCES');
        }
      },
      warn
    });

    expect(store.createIfAbsent('{}')).toEqual({failure: 'permission', kind: 'failed'});
    expect(fs.existsSync(filePath)).toBe(false);
    expect(temporaryNames(workspace)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Couldn't write"), {failure: 'permission'});
  });

  test('does not mistake a temporary-file name collision for an existing target', () => {
    const workspace = createWorkspace();
    const filePath = targetPathIn(workspace);
    const store = createFileKeybindingsStore({
      filePath,
      fs: {
        ...realFileSystem(),
        openSync: () => {
          throw errorWithCode('EEXIST');
        }
      },
      warn: mock(() => {})
    });

    expect(store.createIfAbsent('{}')).toEqual({failure: 'other', kind: 'failed'});
    expect(fs.existsSync(filePath)).toBe(false);
    expect(temporaryNames(workspace)).toEqual([]);
  });

  test('creates through a dangling symlink without replacing the link', () => {
    const workspace = createWorkspace();
    const target = path.join(workspace, 'dotfiles-keybindings.json5');
    const filePath = targetPathIn(workspace);
    fs.symlinkSync(path.basename(target), filePath);
    const store = createFileKeybindingsStore({filePath});

    expect(store.createIfAbsent('{}')).toEqual({kind: 'written'});
    expect(fs.lstatSync(filePath).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('{}');
    expect(store.createIfAbsent(USER_TEXT)).toEqual({kind: 'existing'});
    expect(fs.readFileSync(target, 'utf8')).toBe('{}');
  });

  test('overlapping startup cleanup leaves an active publisher temporary file', () => {
    const workspace = createWorkspace();
    const filePath = targetPathIn(workspace);
    const cleanupStore = createFileKeybindingsStore({filePath});
    const publisher = createFileKeybindingsStore({
      filePath,
      fs: {
        ...realFileSystem(),
        linkSync: (temporary, target) => {
          cleanupStore.removeStaleTemporaryFiles();
          expect(fs.existsSync(temporary)).toBe(true);
          return fs.linkSync(temporary, target);
        }
      }
    });

    expect(publisher.createIfAbsent(USER_TEXT)).toEqual({kind: 'written'});
    expect(fs.readFileSync(filePath, 'utf8')).toBe(USER_TEXT);
    expect(temporaryNames(workspace)).toEqual([]);
  });
});

describe('keybindings service bootstrap race', () => {
  test('reads the winning file when seed preparation fails after it appears', () => {
    const memory = createMemoryKeybindingsStore();
    const store: KeybindingsStore = {
      ...memory,
      createIfAbsent: () => {
        memory.setText(USER_TEXT);
        return {failure: 'permission', kind: 'failed'};
      }
    };
    const notices: KeybindingsNotice[] = [];
    const service = createKeybindingsService({
      codec: keybindingsCodec,
      report: (notice) => notices.push(notice),
      store
    });

    expect(service.start({keymaps: LEGACY_KEYMAPS, kind: 'parsed-keymaps'})).toEqual({
      keymaps: USER_KEYMAPS,
      kind: 'applied',
      origin: 'file'
    });
    expect(memory.peek()).toEqual({kind: 'present', text: USER_TEXT});
    expect(notices).toEqual([]);
  });

  test('applies the concurrently created file instead of the legacy seed', () => {
    const memory = createMemoryKeybindingsStore();
    let hasRaced = false;
    const store: KeybindingsStore = {
      ...memory,
      read: () => {
        const observed = memory.read();
        if (!hasRaced && observed.kind === 'missing') {
          hasRaced = true;
          memory.setText(USER_TEXT);
        }
        return observed;
      }
    };
    const notices: KeybindingsNotice[] = [];
    const service = createKeybindingsService({
      codec: keybindingsCodec,
      report: (notice) => notices.push(notice),
      store
    });

    expect(service.start({keymaps: LEGACY_KEYMAPS, kind: 'parsed-keymaps'})).toEqual({
      keymaps: USER_KEYMAPS,
      kind: 'applied',
      origin: 'file'
    });
    expect(memory.peek()).toEqual({kind: 'present', text: USER_TEXT});
    expect(memory.writtenTexts()).toEqual([]);
    expect(memory.writeAttempts()).toBe(1);
    expect(notices).toEqual([]);
  });

  test('reads a replacement file when the configured symlink changes during publication', () => {
    const workspace = createWorkspace();
    const filePath = targetPathIn(workspace);
    const danglingTarget = path.join(workspace, 'dotfiles-keybindings.json5');
    const store = createFileKeybindingsStore({
      filePath,
      fs: {
        ...realFileSystem(),
        linkSync: (temporary, target) => {
          fs.unlinkSync(filePath);
          fs.writeFileSync(filePath, USER_TEXT, 'utf8');
          return fs.linkSync(temporary, target);
        }
      },
      warn: mock(() => {})
    });
    fs.symlinkSync(path.basename(danglingTarget), filePath);
    const notices: KeybindingsNotice[] = [];
    const service = createKeybindingsService({
      codec: keybindingsCodec,
      report: (notice) => notices.push(notice),
      store
    });

    expect(service.start({keymaps: LEGACY_KEYMAPS, kind: 'parsed-keymaps'})).toEqual({
      keymaps: USER_KEYMAPS,
      kind: 'applied',
      origin: 'file'
    });
    expect(fs.lstatSync(filePath).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(USER_TEXT);
    expect(fs.readFileSync(danglingTarget, 'utf8')).toBe(serializeKeybindings(LEGACY_KEYMAPS));
    expect(temporaryNames(workspace)).toEqual([]);
    expect(notices).toEqual([]);
  });

  test('does not replace a concurrently created invalid file', () => {
    const memory = createMemoryKeybindingsStore();
    const store: KeybindingsStore = {
      ...memory,
      read: () => {
        const observed = memory.read();
        if (observed.kind === 'missing') memory.setText('{invalid');
        return observed;
      }
    };
    const notices: KeybindingsNotice[] = [];
    const service = createKeybindingsService({
      codec: keybindingsCodec,
      report: (notice) => notices.push(notice),
      store
    });

    expect(service.start({keymaps: LEGACY_KEYMAPS, kind: 'parsed-keymaps'})).toMatchObject({
      basis: 'empty',
      cause: 'invalid',
      kind: 'kept'
    });
    expect(memory.peek()).toEqual({kind: 'present', text: '{invalid'});
    expect(memory.writtenTexts()).toEqual([]);
    expect(notices.some((notice) => notice.kind === 'invalid-file')).toBe(true);
  });
});

for (const occupied of [1, 7, 8]) {
  test(`exclusive publication with ${occupied} occupied sibling names`, () => {
    const root = createWorkspace();
    const filePath = targetPathIn(root);
    const sibling = (index: number) => `.${path.basename(filePath)}.123.${index}.tmp`;
    const existing = Array.from({length: occupied}, (_, index) => path.join(root, sibling(index)));
    for (const name of existing) fs.writeFileSync(name, 'other publisher');
    let attempts = 0;
    const store = createFileKeybindingsStore({filePath, temporaryName: () => sibling(attempts++)});
    const result = store.createIfAbsent('seed');
    expect(attempts).toBe(Math.min(8, occupied + 1));
    expect(result.kind).toBe(occupied === 8 ? 'failed' : 'written');
    if (occupied === 8) expect(fs.existsSync(filePath)).toBe(false);
    else expect(fs.readFileSync(filePath, 'utf8')).toBe('seed');
    for (const name of existing) expect(fs.readFileSync(name, 'utf8')).toBe('other publisher');
    expect(temporaryNames(root).toSorted()).toEqual(existing.map((name) => path.basename(name)).toSorted());
  });
}

for (const operation of ['write', 'createIfAbsent'] as const) {
  test(`${operation} reports a failed name source without removing any sibling`, () => {
    const root = createWorkspace();
    const filePath = targetPathIn(root);
    const occupied = '.keybindings.json5.42.1.tmp';
    fs.writeFileSync(path.join(root, occupied), 'other publisher');
    let calls = 0;
    const store = createFileKeybindingsStore({
      filePath,
      temporaryName: () => {
        if (++calls === 1) return occupied;
        throw new Error('Name source unavailable');
      }
    });
    expect(store[operation]('seed').kind).toBe('failed');
    expect(calls).toBe(2);
    expect(fs.readFileSync(path.join(root, occupied), 'utf8')).toBe('other publisher');
    expect(fs.existsSync(filePath)).toBe(false);
  });

  test(`${operation} span includes the time spent flushing bytes`, () => {
    let now = 0;
    const completed: string[] = [];
    const store = createFileKeybindingsStore({
      filePath: targetPathIn(createWorkspace()),
      fs: {
        ...realFileSystem(),
        fsyncSync(fd) {
          fs.fsyncSync(fd);
          now += 37;
        }
      },
      spans: {
        begin(operationName) {
          const start = now;
          return (outcome) => {
            completed.push(`${operationName}:${outcome}:${now - start}`);
          };
        }
      }
    });
    expect(store[operation]('seed').kind).toBe('written');
    expect(completed).toEqual(['keybindings-write:written:37']);
  });
}

test('reports the existing outcome for create-if-absent publication', () => {
  const completed: string[] = [];
  const store = createFileKeybindingsStore({
    filePath: targetPathIn(createWorkspace()),
    spans: {
      begin: (operation) => (outcome) => {
        completed.push(`${operation}:${outcome}`);
      }
    }
  });

  expect(store.createIfAbsent('seed')).toEqual({kind: 'written'});
  expect(store.createIfAbsent('replacement')).toEqual({kind: 'existing'});
  expect(completed).toEqual(['keybindings-write:written', 'keybindings-write:existing']);
});
