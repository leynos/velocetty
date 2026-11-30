/**
 * @file The plugin runtime's write-once settings persistence.
 *
 * The unit owns three behaviours a window can observe: a call before the root
 * configures it warns and persists nothing, a configured call writes once, and
 * a thrown attempt logs a bounded line and retries on the next call.
 */
import {beforeAll, expect, test} from 'bun:test';
import JSON5 from 'json5';

import {GOLDEN_PATH_PLUGIN_ID, goldenPathSettingsDefaults} from '@shared/runtime/golden-path-demo';
import {
  createPluginSettingsPersistence,
  type PluginRuntimeOptions
} from '../../app/runtime/plugin-settings-persistence';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';
import {registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {importFresh} from '../testUtils/import-fresh';
import {createTestWriterRuntime} from '../testUtils/writer-runtime';

const CONFIG_PATH = '/tmp/plugin-persistence.json5';
const INITIAL = `{
  config: {defaultProfile: 'default', profiles: [{name: 'default', config: {}}]},
  plugins: [],
  localPlugins: [],
  keymaps: {},
}`;

let ensureRuntimePluginSettingsPersisted: typeof import('../../app/runtime/plugin-runtime').ensureRuntimePluginSettingsPersisted;

beforeAll(async () => {
  // plugin-runtime imports the Electron-backed paths module at load time.
  resetElectronMock();
  registerElectronMock();
  ({ensureRuntimePluginSettingsPersisted} = await importFresh<typeof import('../../app/runtime/plugin-runtime')>(
    '../../app/runtime/plugin-runtime',
    'plugin_settings_persistence'
  ));
});

/** Asserts the file holds the golden-path plugin's defaults. */
const expectPersistedNamespace = (fileSystem: ReturnType<typeof createMemoryConfigFileSystem>): void => {
  expect(JSON5.parse(fileSystem.readFile(CONFIG_PATH) ?? '{}')).toMatchObject({
    config: {plugins: {[GOLDEN_PATH_PLUGIN_ID]: goldenPathSettingsDefaults}}
  });
};

test('a call before configuration warns and does not persist', () => {
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(CONFIG_PATH, INITIAL);
  const logs: string[] = [];
  const persistence = createPluginSettingsPersistence({
    persist: (options) => ensureRuntimePluginSettingsPersisted(options),
    warn: (message) => logs.push(message)
  });

  persistence.ensurePersisted();

  expect(logs).toEqual(['[runtime-plugins] Plugin runtime is not configured; settings defaults were not persisted.']);
  expect(fileSystem.writes).toHaveLength(0);

  persistence.configure({configFilePath: CONFIG_PATH, fileSystem, writerRuntime: createTestWriterRuntime()});
  persistence.ensurePersisted();

  expect(fileSystem.writes).toHaveLength(1);
  expectPersistedNamespace(fileSystem);
});

test('configure hands the supplied options to the persistence step', () => {
  const seen: PluginRuntimeOptions[] = [];
  const persistence = createPluginSettingsPersistence({
    persist: (options) => seen.push(options),
    warn: () => {}
  });
  const options: PluginRuntimeOptions = {
    configFilePath: CONFIG_PATH,
    fileSystem: createMemoryConfigFileSystem(),
    writerRuntime: createTestWriterRuntime()
  };

  persistence.configure(options);
  persistence.ensurePersisted();

  expect(seen).toEqual([options]);
});

test('a configured call persists once and later calls are no-ops', () => {
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(CONFIG_PATH, INITIAL);
  const persistence = createPluginSettingsPersistence({
    persist: (options) => ensureRuntimePluginSettingsPersisted(options),
    warn: () => {}
  });
  persistence.configure({configFilePath: CONFIG_PATH, fileSystem, writerRuntime: createTestWriterRuntime()});

  persistence.ensurePersisted();
  persistence.ensurePersisted();

  expect(fileSystem.writes).toHaveLength(1);
});

test('a thrown attempt logs a bounded line and retries on the next call', () => {
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(CONFIG_PATH, INITIAL);
  const logs: string[] = [];
  let attempts = 0;
  const persistence = createPluginSettingsPersistence({
    persist: (options) => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error(`cannot write ${CONFIG_PATH}`);
      }
      ensureRuntimePluginSettingsPersisted(options);
    },
    warn: (message, details) => {
      logs.push(message);
      if (details !== undefined) {
        logs.push(JSON.stringify(details));
      }
    }
  });
  persistence.configure({configFilePath: CONFIG_PATH, fileSystem, writerRuntime: createTestWriterRuntime()});

  persistence.ensurePersisted();

  const logged = logs.join('\n');
  expect([
    logged.includes('Failed to persist runtime plugin settings defaults.'),
    logged.includes('"operation":"plugin-settings"'),
    logged.includes(CONFIG_PATH)
  ]).toEqual([true, true, false]);
  expect(fileSystem.writes).toHaveLength(0);

  persistence.ensurePersisted();

  expect(attempts).toBe(2);
  expect(fileSystem.writes).toHaveLength(1);
  expectPersistedNamespace(fileSystem);
});
