/**
 * @file Covers how the plugin runtime reports a failed persistence attempt.
 *
 * A config path names the user's home directory and a thrown message can quote
 * the file, so each diagnostic here must carry only a closed reason code or a
 * bounded error description.
 */
import {beforeAll, expect, test} from 'bun:test';

import {GOLDEN_PATH_PLUGIN_ID, goldenPathSettingsDefaults} from '@shared/runtime/golden-path-demo';
import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import type {
  ensureRuntimePluginSettingsPersisted as ensureRuntimePluginSettingsPersistedType,
  setRuntimePluginEnabledPersisted as setRuntimePluginEnabledPersistedType
} from '../../app/runtime/plugin-runtime';
import {createMemoryConfigFileSystem, type MemoryConfigFileSystem} from '../testUtils/config-file-port';
import {registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {importFresh} from '../testUtils/import-fresh';
import {createTestWriterRuntime} from '../testUtils/writer-runtime';

const CONFIG_PATH = '/tmp/config.json5';

let ensureRuntimePluginSettingsPersisted: typeof ensureRuntimePluginSettingsPersistedType;
let setRuntimePluginEnabledPersisted: typeof setRuntimePluginEnabledPersistedType;

beforeAll(async () => {
  // plugin-runtime imports app/config/paths, which imports Electron at module
  // initialization time. Register the mock first so this suite is deterministic
  // regardless of test-file ordering.
  resetElectronMock();
  registerElectronMock();
  ({ensureRuntimePluginSettingsPersisted, setRuntimePluginEnabledPersisted} = await importFresh<
    typeof import('../../app/runtime/plugin-runtime')
  >('../../app/runtime/plugin-runtime', 'runtime_plugin_settings_diagnostics'));
});

const createReadWritePair = (initialContent: string) => {
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(CONFIG_PATH, initialContent);
  return {fileSystem, getWrites: () => fileSystem.writes.map((write) => write.text)};
};

const assertParseErrorBehaviour = <T>(
  invoke: (deps: {fileSystem: MemoryConfigFileSystem; log: (message: string) => void}) => T,
  expectedResult: T,
  expectedErrorMessage: string
): void => {
  const {fileSystem, getWrites} = createReadWritePair('{config:');
  const logged: string[] = [];

  const persisted = invoke({fileSystem, log: (message) => logged.push(message)});

  expect(persisted).toEqual(expectedResult);
  expect(getWrites()).toHaveLength(0);
  expect(logged).toEqual([expectedErrorMessage]);
};

test('ensureRuntimePluginSettingsPersisted does not write on parse errors', () => {
  assertParseErrorBehaviour(
    ({fileSystem, log}) =>
      ensureRuntimePluginSettingsPersisted({
        configFilePath: CONFIG_PATH,
        fileSystem,
        writerRuntime: createTestWriterRuntime(),
        log
      }),
    {},
    '[runtime-plugins] Failed to parse the configuration. Returning empty namespace.'
  );
});

test('setRuntimePluginEnabledPersisted returns fallback settings on parse errors', () => {
  assertParseErrorBehaviour(
    ({fileSystem, log}) =>
      setRuntimePluginEnabledPersisted(GOLDEN_PATH_PLUGIN_ID, false, {
        configFilePath: CONFIG_PATH,
        fileSystem,
        writerRuntime: createTestWriterRuntime(),
        log
      }),
    {...goldenPathSettingsDefaults, enabled: false},
    '[runtime-plugins] Failed to parse the configuration. Returning fallback settings.'
  );
});

test('oversized config cannot be persisted through the plugin runtime', () => {
  const {fileSystem, getWrites} = createReadWritePair(' '.repeat(USER_FILE_MAX_BYTES.config + 1));
  const logged: string[] = [];

  const namespace = ensureRuntimePluginSettingsPersisted({
    configFilePath: CONFIG_PATH,
    fileSystem,
    writerRuntime: createTestWriterRuntime(),
    log: (message) => logged.push(message)
  });

  expect(namespace).toEqual({});
  expect(getWrites()).toEqual([]);
  expect(logged).toContain('[runtime-plugins] Configuration source exceeds the byte limit. Returning empty namespace.');
});

test('an oversized source cannot supply existing settings for an enabled-state change', () => {
  const plugins = {[GOLDEN_PATH_PLUGIN_ID]: {enabled: true, tabPrefix: 'Custom'}};
  const oversized = JSON.stringify({config: {plugins}}).padEnd(USER_FILE_MAX_BYTES.config + 1);
  const {fileSystem, getWrites} = createReadWritePair(oversized);
  const logged: string[] = [];

  const result = setRuntimePluginEnabledPersisted(GOLDEN_PATH_PLUGIN_ID, false, {
    configFilePath: CONFIG_PATH,
    fileSystem,
    writerRuntime: createTestWriterRuntime(),
    log: (message) => logged.push(message)
  });

  expect(result).toEqual({...goldenPathSettingsDefaults, enabled: false});
  expect(getWrites()).toEqual([]);
  expect(logged).toEqual([
    '[runtime-plugins] Configuration source exceeds the byte limit. Returning fallback settings.'
  ]);
});

test('a refused plugin write logs its bounded reason and not the config path', () => {
  const {fileSystem} = createReadWritePair('{config: {}}');
  // A non-retryable fault ends the write on its first attempt, so the plugin
  // runtime reports the writer's closed reason code.
  fileSystem.queueFault('rename', 'EIO');
  const logged: string[] = [];

  ensureRuntimePluginSettingsPersisted({
    configFilePath: CONFIG_PATH,
    fileSystem,
    writerRuntime: createTestWriterRuntime(),
    log: (message) => logged.push(message)
  });

  expect(logged).toContain('config writer failed: {"code":"EIO","name":"Error"}');
  expect(logged).toContain('[runtime-plugins] The runtime plugin settings patch was refused (reason=io-error).');
  expect(logged.join('\n')).not.toContain(CONFIG_PATH);
});

test('a thrown persistence failure logs bounded fields instead of the raw error', () => {
  const fileSystem = createMemoryConfigFileSystem();
  const failure = Object.assign(new Error(`EACCES: permission denied, open '${CONFIG_PATH}'`), {code: 'EACCES'});
  const failingSystem = {
    ...fileSystem,
    readText: () => {
      throw failure;
    }
  };
  const logged: unknown[][] = [];

  const namespace = ensureRuntimePluginSettingsPersisted({
    configFilePath: CONFIG_PATH,
    fileSystem: failingSystem,
    writerRuntime: createTestWriterRuntime(),
    log: (...line) => logged.push(line)
  });

  expect(namespace).toEqual({});
  expect(logged).toContainEqual([
    '[runtime-plugins] Failed to persist the plugin settings defaults. Returning empty namespace.',
    {code: 'EACCES', name: 'Error'}
  ]);
  expect(JSON.stringify(logged)).not.toContain(CONFIG_PATH);
});
