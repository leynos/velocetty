/**
 * @file The merge rules for runtime plugin settings.
 *
 * The runtime merges each manifest's defaults under the user's stored values,
 * then writes only the plugins whose resolved settings changed.
 * `mergePluginSettingsDefaults` returns a new namespace and leaves its
 * argument untouched; `mergePluginEnabledSettings` is pure. A test can drive
 * both with no file system.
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
 * Returns a new namespace and does not write into the argument, so a caller
 * can keep the previous value while the patches are written. Only a plugin
 * whose resolved value differs is reported as a patch.
 *
 * @param namespace - The stored plugin namespaces, read but never modified.
 * @param manifests - The manifests whose defaults must be present.
 * @returns The merged namespace and the patches to persist.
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
  const patches = manifests.flatMap((manifest): PluginSettingsPatch[] => {
    const existingSettings = namespace[manifest.id];
    const existing = isJsonObject(existingSettings) ? existingSettings : {};
    const merged = merge({}, manifest.settingsDefaults, existing) satisfies JsonObject;
    return isEqual(existing, merged) ? [] : [{pluginId: manifest.id, settings: merged}];
  });
  // The namespace is rebuilt in one step, so a plugin with no patch keeps the
  // stored object and the caller's argument is never assigned into.
  const replaced = Object.fromEntries(patches.map((patch): [string, JsonObject] => [patch.pluginId, patch.settings]));
  return {namespace: {...namespace, ...replaced}, patches};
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
