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
});

describe('keybindings service bootstrap race', () => {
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
