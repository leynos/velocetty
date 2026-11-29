/**
 * @file The pure merge rules for runtime plugin settings.
 *
 * The runtime merges each manifest's defaults under the user's stored values,
 * then writes only the plugins whose resolved settings changed. Both rules are
 * pure over plain objects, so a test can drive them with no file system.
 */
import isEqual from 'lodash/isEqual';
import merge from 'lodash/merge';

import {isJsonObject} from '../utils/runtime-guards';

import type {JsonObject} from '@shared/types/json';

/** The plugin namespaces the runtime owns inside `config.plugins`. */
export type RuntimePluginSettingsNamespace = Record<string, JsonObject>;

/** One manifest's contribution to the namespace. */
export type PluginSettingsDefault = {
  readonly id: string;
  readonly settingsDefaults: JsonObject;
};

/** One resolved plugin whose stored settings must be updated. */
export type PluginSettingsPatch = {
  readonly pluginId: string;
  readonly settings: JsonObject;
};

/** The namespace after the merge, and the plugins that changed. */
export type PluginSettingsMerge = {
  readonly namespace: RuntimePluginSettingsNamespace;
  readonly patches: readonly PluginSettingsPatch[];
};

/**
 * Merges each manifest's defaults under the stored values.
 *
 * The namespace is updated in place, matching the import path's document
 * model; only a plugin whose resolved value differs is reported as a patch.
 *
 * @param namespace - The plugin namespaces, updated in place.
 * @param manifests - The manifests whose defaults must be present.
 * @returns The same namespace and the patches to persist.
 *
 * @example
 * ```ts
 * mergePluginSettingsDefaults({}, [{id: 'demo', settingsDefaults: {enabled: true}}]).patches.length; // 1
 * ```
 */
export const mergePluginSettingsDefaults = (
  namespace: RuntimePluginSettingsNamespace,
  manifests: readonly PluginSettingsDefault[]
): PluginSettingsMerge => {
  const patches: PluginSettingsPatch[] = [];
  for (const manifest of manifests) {
    const existingSettings = namespace[manifest.id];
    const existing = isJsonObject(existingSettings) ? existingSettings : {};
    const merged = merge({}, manifest.settingsDefaults, existing) satisfies JsonObject;
    if (!isEqual(existing, merged)) {
      namespace[manifest.id] = merged;
      patches.push({pluginId: manifest.id, settings: merged});
    }
  }
  return {namespace, patches};
};

/**
 * Resolves one plugin's settings with the enabled flag applied.
 *
 * @param manifestDefaults - The plugin's manifest defaults.
 * @param existing - The stored settings, if any.
 * @param enabled - The requested enabled state.
 * @returns The merged settings.
 *
 * @example
 * ```ts
 * mergePluginEnabledSettings({message: 'hi'}, {message: 'bye'}, false);
 * // {message: 'bye', enabled: false}
 * ```
 */
export const mergePluginEnabledSettings = (
  manifestDefaults: JsonObject,
  existing: JsonObject,
  enabled: boolean
): JsonObject => merge({}, manifestDefaults, existing, {enabled}) satisfies JsonObject;
