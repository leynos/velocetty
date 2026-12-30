/** @file Guards keybindings state and bytes against oversized user files. */
import {afterEach, expect, test} from 'bun:test';
import * as fs from 'node:fs';

import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {createKeybindingsService} from '../../app/config/keybindings';
import {keybindingsCodec} from '../../app/config/keybindings-codec';
import type {KeybindingsNotice} from '../../app/config/keybindings-ports';
import {createFileKeybindingsStore} from '../../app/config/keybindings-store';
import {cleanupWorkspaces, createWorkspace, targetPathIn} from '../testUtils/keybindings-store-harness';

afterEach(cleanupWorkspaces);

test('an oversized existing file cannot trigger a legacy seed', () => {
  const filePath = targetPathIn(createWorkspace());
  const bytes = ' '.repeat(USER_FILE_MAX_BYTES.keybindings + 1);
  fs.writeFileSync(filePath, bytes);
  const store = createFileKeybindingsStore({filePath, warn: () => {}});
  const notices: KeybindingsNotice[] = [];
  const service = createKeybindingsService({codec: keybindingsCodec, report: (notice) => notices.push(notice), store});

  expect(service.start({kind: 'parsed-keymaps', keymaps: {'window:new': 'ctrl+n'}})).toMatchObject({
    kind: 'kept',
    cause: 'unreadable',
    basis: 'empty'
  });
  expect(store.read()).toEqual({kind: 'unreadable', failure: 'too-large'});
  expect(fs.readFileSync(filePath, 'utf8')).toBe(bytes);
  expect(notices).toEqual([{basis: 'empty', failure: 'too-large', kind: 'unreadable-file'}]);
});

test('an oversized reload keeps the last accepted keymaps', () => {
  const filePath = targetPathIn(createWorkspace());
  fs.writeFileSync(filePath, `{'window:new': 'ctrl+n'}`);
  const store = createFileKeybindingsStore({filePath, warn: () => {}});
  const service = createKeybindingsService({codec: keybindingsCodec, report: () => {}, store});
  expect(service.start({kind: 'parsed-empty'})).toMatchObject({kind: 'applied', origin: 'file'});

  fs.writeFileSync(filePath, ' '.repeat(USER_FILE_MAX_BYTES.keybindings + 1));
  expect(service.reload()).toMatchObject({
    kind: 'kept',
    cause: 'unreadable',
    basis: 'last-known-good',
    keymaps: {'window:new': 'ctrl+n'}
  });
});

test('oversized proposed writes refuse without replacing or seeding', () => {
  const filePath = targetPathIn(createWorkspace());
  const store = createFileKeybindingsStore({filePath, warn: () => {}});
  const text = 'é'.repeat(USER_FILE_MAX_BYTES.keybindings / 2 + 1);
  expect(store.createIfAbsent(text)).toEqual({kind: 'failed', failure: 'too-large'});
  expect(fs.existsSync(filePath)).toBe(false);

  fs.writeFileSync(filePath, '{}');
  expect(store.write(text)).toEqual({kind: 'failed', failure: 'too-large'});
  expect(fs.readFileSync(filePath, 'utf8')).toBe('{}');
});

test('a small explicit import cannot replace an oversized keybindings file', () => {
  const filePath = targetPathIn(createWorkspace());
  const bytes = ' '.repeat(USER_FILE_MAX_BYTES.keybindings + 1);
  fs.writeFileSync(filePath, bytes);
  const store = createFileKeybindingsStore({filePath, warn: () => {}});
  const notices: KeybindingsNotice[] = [];
  const service = createKeybindingsService({codec: keybindingsCodec, report: (notice) => notices.push(notice), store});
  service.start({kind: 'parsed-empty'});

  expect(service.importKeybindings({sourceLabel: 'import.json5', text: '{}'})).toEqual({
    kind: 'failed',
    failure: 'too-large'
  });
  expect(notices.at(-1)).toEqual({kind: 'import-failed', failure: 'too-large'});
  expect(fs.readFileSync(filePath, 'utf8')).toBe(bytes);
});
