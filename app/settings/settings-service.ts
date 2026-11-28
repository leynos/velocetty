/**
 * @file The main-process settings authority.
 *
 * The service answers "what are the current values?" and performs writes and
 * resets through the single config writer. It owns the two file-state rules:
 * a legacy `hyper.json` is read-only, and a schema-invalid file may only be
 * edited on the keys that carry a diagnostic, so a user can fix it without the
 * UI pretending a write was saved.
 */

import JSON5 from 'json5';

import {
  lastPathSegment,
  asConfigFilePath,
  type ConfigEditRequest,
  type ConfigWriteFailureReason,
  type ConfigWriterDependencies,
  writeConfigEdit
} from '../config/config-file-writer';
import {observeSettingsWrite, type ConfigSpanRecorder} from '../config/config-spans';
import {isJsonObject} from '../utils/runtime-guards';
import {checkWritePolicy, isWritableSettingKey} from './settings-write-policy';
import {concernsKeyPath} from '../config/key-concerns';
import {createWriteQueue} from './write-queue';
import {diagnostic, diagnosticsOf, parseDiagnostics} from './settings-validation';
import {refusedOutcome, settingsFailureOf, snapshotOf} from './settings-projection';

import type {ConfigMetrics} from '../config/config-metrics';
import type {configValidationDiagnostic} from '@shared/types/config';
import type {JsonObject, JsonValue} from '@shared/types/json';
import type {SettingTarget, SettingsSnapshot, SettingsWriteOutcome} from '@shared/settings/protocol';

import type {FileRead} from './file-state';
import type {SettingsFileKind} from './settings-file-kind';

/** The injected dependencies of the settings service. */
export type SettingsServiceDependencies = {
  /** The active config file. */
  readonly filePath: string;
  /**
   * How the file may be treated, decided by the composition root from the
   * resolved path; the service itself reads no path rules.
   */
  readonly fileKind: SettingsFileKind;
  /** The writer's port is the only file-system access this service makes. */
  readonly writer: ConfigWriterDependencies;
  /** The built-in defaults, as they appear in `config-default.json`. */
  readonly defaults: JsonObject;
  readonly getDefaultProfileName: () => string;
  /** The write observer: one span, the outcome counters, and one bounded line. */
  readonly spans?: ConfigSpanRecorder;
  readonly metrics?: Pick<ConfigMetrics, 'increment'>;
  readonly log?: (message: string) => void;
};

/** The service the IPC layer calls. */
export type SettingsService = {
  readonly readSnapshot: () => SettingsSnapshot;
  readonly setValue: (target: SettingTarget, value: JsonValue) => Promise<SettingsWriteOutcome>;
  readonly resetValue: (target: SettingTarget) => Promise<SettingsWriteOutcome>;
};

const userValuesOf = (parsed: JsonValue): JsonObject =>
  isJsonObject(parsed) && isJsonObject(parsed.config) ? parsed.config : {};

/** The read result for a file that exists but cannot be read or stat'ed. */
const unreadableFile = (): FileRead => ({
  kind: 'unreadable',
  diagnostics: [diagnostic('/', 'The config file could not be read.', 'Check the file permissions.')]
});

const readConfigFile = (dependencies: SettingsServiceDependencies): FileRead => {
  const filePath = asConfigFilePath(dependencies.filePath);
  let isPresent: boolean;
  try {
    isPresent = dependencies.writer.ports.fileSystem.stat(filePath) !== null;
  } catch {
    // `getSnapshot` must answer with a file state, not throw: the renderer
    // needs the tab and its diagnostic, and a `stat` failure such as EACCES is
    // the same user-visible condition as an unreadable file.
    return unreadableFile();
  }
  if (!isPresent) {
    return {kind: 'missing'};
  }
  let text: string;
  try {
    text = dependencies.writer.ports.fileSystem.readText(filePath);
  } catch {
    return unreadableFile();
  }
  let parsed: JsonValue;
  try {
    // SAFETY: JSON5.parse produces only JSON5 primitives, arrays, and objects.
    parsed = JSON5.parse(text) as JsonValue;
  } catch (error) {
    return {kind: 'unparseable', diagnostics: parseDiagnostics(error)};
  }
  const userValues = userValuesOf(parsed);
  if (dependencies.fileKind === 'legacy-json') {
    return {kind: 'legacy', userValues};
  }
  // The load path validates the whole raw config, including the top-level
  // plugin and keymap fields. Report every problem here too: returning only the
  // first would hide a key the user is allowed to repair.
  const diagnostics = diagnosticsOf(parsed);
  if (diagnostics.length > 0) {
    return {kind: 'invalid', userValues, diagnostics};
  }
  return {kind: 'ok', userValues};
};

const concernsKey = (item: configValidationDiagnostic, key: string): boolean =>
  concernsKeyPath(item.path, `/config/${key}`);

type Precheck = {readonly kind: 'proceed'} | {readonly kind: 'refused'; readonly outcome: SettingsWriteOutcome};

/**
 * Creates the settings service.
 *
 * @param dependencies - File-system, writer, defaults, and the write observer.
 * @returns The service used by the IPC handlers.
 */
export const createSettingsService = (dependencies: SettingsServiceDependencies): SettingsService => {
  const readSnapshot = (): SettingsSnapshot =>
    snapshotOf({
      read: readConfigFile(dependencies),
      revision: dependencies.writer.revision.currentRevision(),
      filePath: dependencies.filePath,
      defaults: dependencies.defaults,
      defaultProfileName: dependencies.getDefaultProfileName()
    });

  const precheck = (target: SettingTarget): Precheck => {
    if (dependencies.fileKind === 'legacy-json') {
      return {kind: 'refused', outcome: refusedOutcome('legacy-json-config')};
    }
    const read = readConfigFile(dependencies);
    if (read.kind === 'missing') {
      return {kind: 'refused', outcome: refusedOutcome('config-file-missing')};
    }
    if (read.kind === 'unparseable') {
      return {kind: 'refused', outcome: refusedOutcome('user-config-unparseable')};
    }
    if (read.kind === 'unreadable') {
      return {kind: 'refused', outcome: refusedOutcome('user-config-unreadable')};
    }
    if (read.kind === 'invalid' && !read.diagnostics.some((item) => concernsKey(item, target.key))) {
      return {kind: 'refused', outcome: refusedOutcome('user-config-invalid')};
    }
    return {kind: 'proceed'};
  };

  const runWrite = async (request: ConfigEditRequest): Promise<SettingsWriteOutcome> => {
    const outcome = await writeConfigEdit(dependencies.writer, dependencies.filePath, request, {
      checkPolicy: (segments, value) => checkWritePolicy(lastPathSegment(segments), value)
    });
    if (outcome.kind === 'written') {
      return {kind: 'applied', snapshot: readSnapshot(), durability: outcome.durability};
    }
    if (outcome.diagnostics !== undefined && outcome.diagnostics.length > 0) {
      return {kind: 'rejected', diagnostics: outcome.diagnostics};
    }
    return refusedOutcome(settingsFailureOf(outcome.reason));
  };

  const writeQueue = createWriteQueue();

  const setValue = (target: SettingTarget, value: JsonValue): Promise<SettingsWriteOutcome> =>
    writeQueue.enqueue(() =>
      observeSettingsWrite(dependencies, async () => {
        const prechecked = precheck(target);
        if (prechecked.kind === 'refused') {
          return prechecked.outcome;
        }
        const policy = checkWritePolicy(target.key, value);
        if (policy.length > 0) {
          return {kind: 'rejected', diagnostics: policy};
        }
        return runWrite({kind: 'set', path: ['config', target.key], value});
      })
    );

  const resetValue = (target: SettingTarget): Promise<SettingsWriteOutcome> =>
    writeQueue.enqueue(() =>
      observeSettingsWrite(dependencies, async () => {
        // The IPC adapter checks the key too, but the service is the authority:
        // a direct caller must not be able to remove an arbitrary config key.
        if (!isWritableSettingKey(target.key)) {
          return refusedOutcome('not-editable');
        }
        const prechecked = precheck(target);
        if (prechecked.kind === 'refused') {
          return prechecked.outcome;
        }
        return runWrite({kind: 'remove', path: ['config', target.key]});
      })
    );

  return {readSnapshot, setValue, resetValue};
};
