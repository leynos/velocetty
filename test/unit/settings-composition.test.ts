/**
 * @file The settings service's composition from the config root.
 *
 * `app/start.ts` owns the Electron wiring; this function is the part a test can
 * drive. It must pass the config root's defaults query into the service, so a
 * snapshot reports those defaults rather than a hard-coded set.
 */
import {expect, mock, test} from 'bun:test';

import {createConfigMetrics} from '../../app/config/config-metrics';
import {createConfigSpanRecorder} from '../../app/config/config-spans';
import {createMemoryConfigFileSystem} from '../testUtils/config-file-port';
import {createConfiguredSettingsService} from '../../app/settings/settings-composition';

test('the service receives the config root defaults', () => {
  const getConfigDefaults = mock(() => ({fontSize: 20, shell: '/bin/zsh'}));
  const service = createConfiguredSettingsService({
    configPath: '/home/me/.config/Velocetty/config.json5',
    fileSystem: createMemoryConfigFileSystem(),
    getConfigDefaults,
    getDefaultProfileName: () => 'default',
    metrics: createConfigMetrics(),
    spans: createConfigSpanRecorder({now: () => 0, sink: {info: () => {}, warn: () => {}}}),
    log: () => {}
  });

  const snapshot = service.getSnapshot();

  expect(getConfigDefaults).toHaveBeenCalledTimes(1);
  expect(snapshot.defaultValues).toEqual({fontSize: 20, shell: '/bin/zsh'});
  expect(snapshot.fileStatus).toEqual({kind: 'missing'});
});
