/** @file Exercise the private state adapter at startup, during live edits and after repair. */
import {createRequire} from 'node:module';
import {afterEach, expect, mock, spyOn, test} from 'bun:test';
import type {JsonObject, JsonValue} from '@shared/types/json';
import {createPrivateStore} from '../../app/config/private-store';
import {importFresh} from '../testUtils/import-fresh';
import {registerModuleMock} from '../testUtils/mock-module';

afterEach(() => mock.restore());

// Like electron-store, read the backing text at construction and again on
// each get and set. A failed read must abort a write before serialization.
function fixture(text: string) {
  const file = {text};
  class MemoryStore {
    readonly read: () => JsonObject;

    constructor({deserialize}: {deserialize: (text: string) => JsonObject}) {
      this.read = () => deserialize(file.text);
      this.read();
    }

    get(key: string) {
      return this.read()[key];
    }

    set(key: string, value: JsonValue) {
      file.text = JSON.stringify({...this.read(), [key]: value});
    }
  }
  return {file, MemoryStore, store: createPrivateStore((options) => new MemoryStore(options))};
}

test('window bounds accept a trailing comma and validate each pair independently', async () => {
  const {file, MemoryStore} = fixture('{"windowPosition":[-200,20], "windowSize":[700,450],}');
  const appRequire = createRequire(new URL('../../app/config/windows.ts', import.meta.url));
  registerModuleMock(appRequire.resolve('electron-store'), () => ({default: MemoryStore}));
  const windows = await importFresh<typeof import('../../app/config/windows')>('../../app/config/windows', 'private');
  expect(windows.get()).toEqual({position: [-200, 20], size: [700, 450]});
  file.text = '{"windowPosition":[0,10], "windowSize":[0,420]}';
  expect(windows.get()).toEqual({position: [0, 10], size: [540, 380]});
  file.text = '{"windowPosition":"bad", "windowSize":[700,500]}';
  expect(windows.get()).toEqual({position: [50, 50], size: [700, 500]});
});

test('a comment and a trailing comma survive a read and the next write produces strict JSON', () => {
  const original = '{// private state\n"windowSize":[650,400,], "hyper":{"plugins":"v1"},}';
  const {file, store} = fixture(original);
  expect(store.get('windowSize')).toEqual([650, 400]);
  expect(file.text).toBe(original);
  store.set('windowPosition', [-12, 34]);
  expect(JSON.parse(file.text)).toEqual({windowPosition: [-12, 34], windowSize: [650, 400], hyper: {plugins: 'v1'}});
});

test('failed construction leaves invalid data untouched until the file is repaired', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  for (const damaged of ['{"PRIVATE_TOKEN":', '[]', 'null', '{"a":[NaN]}', '{"a":1e400}']) {
    const {store, file} = fixture(damaged);
    expect(store.get('windowPosition')).toBeUndefined();
    store.set('windowSize', [400, 300]);
    expect(file.text).toBe(damaged);
    file.text = '{"windowSize":[600,400]}';
    expect(store.get('windowSize')).toEqual([600, 400]);
  }
  expect(warn).toHaveBeenCalledTimes(5);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('PRIVATE_TOKEN');
});

test('live damage aborts reads and writes, then a correction restores both', () => {
  const {store, file} = fixture('{"windowPosition":[2,4]}');
  expect(store.get('windowPosition')).toEqual([2, 4]);
  file.text = '{';
  store.set('windowPosition', [100, 200]);
  expect(file.text).toBe('{');
  expect(store.get('windowPosition')).toBeUndefined();
  file.text = '{}';
  store.set('windowPosition', [20, 40]);
  expect(store.get('windowPosition')).toEqual([20, 40]);
});

test('filesystem failures fall back but unrelated errors propagate', () => {
  const store = createPrivateStore(() => {
    throw Object.assign(new Error('unreadable'), {code: 'EACCES'});
  });
  expect(store.get('windowSize')).toBeUndefined();
  const broken = createPrivateStore(() => {
    throw new TypeError('programming error');
  });
  expect(() => broken.get('windowSize')).toThrow('programming error');
});
