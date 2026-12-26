/**
 * @file The merge rules behind runtime plugin settings.
 *
 * Neither rule needs a file system. `mergePluginSettingsDefaults` returns a
 * new namespace and leaves its argument untouched, only a changed plugin is
 * reported as a patch, and `mergePluginEnabledSettings` applies the requested
 * flag without mutating its inputs.
 */
import {expect, test} from 'bun:test';

import {mergePluginEnabledSettings, mergePluginSettingsDefaults} from '../../app/runtime/plugin-settings-merge';

test('manifest defaults fill gaps under the stored values', () => {
  const namespace = {demo: {message: 'stored'}};

  const {namespace: merged, patches} = mergePluginSettingsDefaults(namespace, [
    {id: 'demo', settingsDefaults: {enabled: true, message: 'default'}}
  ]);

  expect(merged['demo']).toEqual({enabled: true, message: 'stored'});
  expect(patches).toHaveLength(1);
  expect(patches[0]?.pluginId).toBe('demo');
});

test('the stored namespace is left unchanged', () => {
  const namespace = {demo: {message: 'stored'}};

  const {namespace: merged} = mergePluginSettingsDefaults(namespace, [
    {id: 'demo', settingsDefaults: {enabled: true}},
    {id: 'fresh', settingsDefaults: {enabled: true}}
  ]);

  expect(namespace).toEqual({demo: {message: 'stored'}});
  expect(merged).not.toBe(namespace);
  expect(merged['fresh']).toEqual({enabled: true});
});

test('a plugin whose stored settings already match is not patched', () => {
  const namespace = {demo: {enabled: true, message: 'default'}};

  const {patches} = mergePluginSettingsDefaults(namespace, [
    {id: 'demo', settingsDefaults: {enabled: true, message: 'default'}}
  ]);

  expect(patches).toEqual([]);
});

test('the enabled merge applies the requested flag over the stored value', () => {
  expect(mergePluginEnabledSettings({message: 'default'}, {message: 'stored', enabled: true}, false)).toEqual({
    message: 'stored',
    enabled: false
  });
});
