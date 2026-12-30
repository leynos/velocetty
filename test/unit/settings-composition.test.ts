/**
 * @file The settings service's composition from the config root.
 *
 * `app/start.ts` owns the Electron wiring; this function is the part a test can
 * drive. It must pass the config root's defaults query into the service, and
 * it must build the writer from the runtime the root supplies rather than from
 * module-level process values.
 */
import {expect, mock, test} from 'bun:test';

import {USER_FILE_MAX_BYTES} from '@shared/config/bounded-file-policy';
import {createConfigMetrics} from '../../app/config/config-metrics';
import {createConfigSpanRecorder} from '../../app/config/config-spans';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';
import {createConfiguredSettingsService} from '../../app/settings/settings-composition';

import type {ConfigWriterRuntime} from '../../app/config/config-writer-composition';

const CONFIG_PATH = '/home/me/.config/Velocetty/config.json5';

/** The span sink the service reports through; nothing asserts on it here. */
const spans = () => createConfigSpanRecorder({now: () => 0, sink: {info: () => {}, warn: () => {}}});

/** A minimal runtime for the cases that only need the service to build. */
const testRuntime = (): ConfigWriterRuntime => ({
  sleep: async () => {
    await Promise.resolve();
  },
  platform: 'linux',
  processId: () => 42,
  newWriteToken: () => 'token',
  revision: {nextRevision: () => 1, currentRevision: () => 0, recordWrittenText: () => {}}
});

test('the service receives the config root defaults', () => {
  const getConfigDefaults = mock(() => ({fontSize: 20, shell: '/bin/zsh'}));
  const service = createConfiguredSettingsService({
    configPath: CONFIG_PATH,
    fileSystem: createMemoryConfigFileSystem(),
    getConfigDefaults,
    getRetainedUserValues: () => ({}),
    getDefaultProfileName: () => 'default',
    metrics: createConfigMetrics(),
    spans: spans(),
    log: () => {},
    writerRuntime: testRuntime()
  });

  const snapshot = service.readSnapshot();

  expect(getConfigDefaults).toHaveBeenCalledTimes(1);
  expect(snapshot.defaultValues).toEqual({fontSize: 20, shell: '/bin/zsh'});
  expect(snapshot.fileStatus).toEqual({kind: 'missing'});
});

test('the composed writer uses the supplied runtime and a read leaves the file unchanged', async () => {
  const fileSystem = createMemoryConfigFileSystem();
  fileSystem.setFile(CONFIG_PATH, '{config: {}}\n');
  const newWriteToken = mock(() => 'token-1');
  const processId = mock(() => 1234);
  const recordWrittenText = mock((_text: string) => {});
  let revision = 0;
  const runtime: ConfigWriterRuntime = {
    sleep: async () => {
      await Promise.resolve();
    },
    platform: 'linux',
    processId,
    newWriteToken,
    revision: {
      nextRevision: () => {
        revision += 1;
        return revision;
      },
      currentRevision: () => revision,
      recordWrittenText
    }
  };
  const service = createConfiguredSettingsService({
    configPath: CONFIG_PATH,
    fileSystem,
    getConfigDefaults: () => ({}),
    getRetainedUserValues: () => ({}),
    getDefaultProfileName: () => 'default',
    metrics: createConfigMetrics(),
    spans: spans(),
    log: () => {},
    writerRuntime: runtime
  });

  const before = fileSystem.readFile(CONFIG_PATH);
  service.readSnapshot();
  expect(fileSystem.readFile(CONFIG_PATH)).toBe(before);

  const outcome = await service.setValue({scope: 'core', key: 'fontSize'}, 16);

  expect(outcome.kind).toBe('applied');
  expect(newWriteToken).toHaveBeenCalled();
  expect(processId).toHaveBeenCalled();
  expect(recordWrittenText).toHaveBeenCalled();
  expect(service.readSnapshot().revision).toBe(1);
});

test('opening Settings after an oversized reload shows retained values without enabling edits', async () => {
  const fileSystem = createMemoryConfigFileSystem();
  const oversized = ' '.repeat(USER_FILE_MAX_BYTES.config + 1);
  fileSystem.setFile(CONFIG_PATH, oversized);
  const service = createConfiguredSettingsService({
    configPath: CONFIG_PATH,
    fileSystem,
    getConfigDefaults: () => ({fontSize: 12}),
    getRetainedUserValues: () => ({fontSize: 16}),
    getDefaultProfileName: () => 'default',
    metrics: createConfigMetrics(),
    spans: spans(),
    log: () => {},
    writerRuntime: testRuntime()
  });

  const snapshot = service.readSnapshot();
  expect(snapshot.fileStatus.kind).toBe('unreadable');
  expect(snapshot.defaultValues.fontSize).toBe(12);
  expect(snapshot.userValues.fontSize).toBe(16);
  expect(await service.resetValue({scope: 'core', key: 'fontSize'})).toEqual({
    kind: 'failed',
    reason: 'user-config-unreadable'
  });
  expect(fileSystem.readFile(CONFIG_PATH)).toBe(oversized);
  fileSystem.setFile(CONFIG_PATH, '{config: {fontSize: 22}}');
  expect(service.readSnapshot().userValues.fontSize).toBe(22);
});
