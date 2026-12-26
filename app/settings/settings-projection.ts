/**
 * @file The settings service's pure projection onto the renderer protocol.
 *
 * A snapshot is derived data: the renderer sees the current revision, the
 * file's status, the user's values, the editable defaults, and the keys the
 * active profile overrides. Keeping the projection here means the service can
 * stay an orchestrator of reads and writes.
 */
import {fileStatusOf, type FileRead} from './file-state';
import {isWritableSettingKey} from './settings-write-policy';
import {transportSafeValues} from './transport-values';

import {isJsonObject} from '../utils/runtime-guards';

import type {JsonObject} from '@shared/types/json';
import type {SettingsSnapshot, SettingsWriteFailure, SettingsWriteOutcome} from '@shared/settings/protocol';
import type {ConfigWriteFailureReason} from '../config/config-file-writer';

/** The bundled defaults, narrowed to the keys the tab may edit. */
export const coreDefaults = (defaults: JsonObject): JsonObject => {
  const values: JsonObject = {};
  for (const key of Object.keys(defaults)) {
    if (isWritableSettingKey(key)) {
      values[key] = defaults[key];
    }
  }
  return values;
};

/** The keys the default profile overrides, in the order the profile lists them. */
export const profileOverriddenKeys = (userValues: JsonObject, defaultProfileName: string): readonly string[] => {
  const profiles = userValues.profiles;
  if (!Array.isArray(profiles)) {
    return [];
  }
  const profile = profiles.find((candidate) => isJsonObject(candidate) && candidate.name === defaultProfileName);
  if (!isJsonObject(profile) || !isJsonObject(profile.config)) {
    return [];
  }
  return Object.keys(profile.config);
};

/** A refused write, in the renderer's vocabulary. */
export const refusedOutcome = (reason: SettingsWriteFailure): SettingsWriteOutcome => ({kind: 'failed', reason});

/**
 * Projects the writer's persistence vocabulary onto the renderer protocol.
 *
 * A total record, so adding a writer reason without a protocol counterpart is a
 * compile error rather than a runtime surprise.
 */
const SETTINGS_FAILURE_OF: Record<ConfigWriteFailureReason, SettingsWriteFailure> = {
  'config-file-missing': 'config-file-missing',
  'source-too-large': 'source-too-large',
  'user-config-unparseable': 'user-config-unparseable',
  'config-not-object': 'config-not-object',
  'duplicate-key': 'duplicate-key',
  'edit-failed': 'edit-failed',
  'not-editable': 'not-editable',
  'io-error': 'io-error'
};

/** Maps one writer refusal onto the protocol's failure reason. */
export const settingsFailureOf = (reason: ConfigWriteFailureReason): SettingsWriteFailure =>
  SETTINGS_FAILURE_OF[reason];

/** Everything one snapshot needs from the service's state and the read. */
export type SnapshotInput = {
  readonly read: FileRead;
  readonly revision: number;
  readonly filePath: string;
  readonly defaults: JsonObject;
  readonly defaultProfileName: string;
};

/**
 * Builds the snapshot the renderer renders.
 *
 * @param input - The read, the current revision, the path, and the defaults.
 * @returns The protocol snapshot.
 */
export const snapshotOf = ({
  read,
  revision,
  filePath,
  defaults,
  defaultProfileName
}: SnapshotInput): SettingsSnapshot => ({
  revision,
  filePath,
  fileStatus: fileStatusOf(read),
  userValues: 'userValues' in read ? transportSafeValues(read.userValues) : {},
  defaultValues: coreDefaults(defaults),
  profileOverriddenKeys: profileOverriddenKeys('userValues' in read ? read.userValues : {}, defaultProfileName)
});
