/**
 * @file The main-process settings authority.
 *
 * The service answers "what are the current values?" and performs writes and
 * resets through the single config writer. It receives a reader that has
 * already turned the file into a `FileRead`, so this module decides what a
 * read means for a command, never how a JSON5 file is parsed.
 *
 * It owns the two file-state rules: a legacy `hyper.json` is read-only, and a
 * schema-invalid file may only be edited on the keys that carry a diagnostic,
 * so a user can fix it without the UI pretending a write was saved.
 */
import {
  lastPathSegment,
  type ConfigEditRequest,
  type ConfigWriterDependencies,
  writeConfigEdit
} from '../config/config-file-writer';
import {observeSettingsWrite, type ConfigSpanRecorder} from '../config/config-spans';
import {checkWritePolicy, isWritableSettingKey} from './settings-write-policy';
import {concernsKeyPath} from '../config/key-concerns';
import {createWriteQueue} from './write-queue';
import {refusedOutcome, settingsFailureOf, snapshotOf} from './settings-projection';

import type {ConfigMetrics} from '../config/config-metrics';
import type {configValidationDiagnostic} from '@shared/types/config';
import type {JsonObject, JsonValue} from '@shared/types/json';
import type {SettingTarget, SettingsSnapshot, SettingsWriteOutcome} from '@shared/settings/protocol';

import type {FileRead} from './file-state';

/** The injected dependencies of the settings service. */
export type SettingsServiceDependencies = {
  /** The active config file. */
  readonly filePath: string;
  /** The reader that turns the file into a `FileRead`; the service parses nothing. */
  readonly readDocument: () => FileRead;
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

const concernsKey = (item: configValidationDiagnostic, key: string): boolean =>
  concernsKeyPath(item.path, `/config/${key}`);

type Precheck = {readonly kind: 'proceed'} | {readonly kind: 'refused'; readonly outcome: SettingsWriteOutcome};

/**
 * Creates the settings service.
 *
 * @param dependencies - The reader, writer, defaults, and the write observer.
 * @returns The service used by the IPC handlers.
 */
export const createSettingsService = (dependencies: SettingsServiceDependencies): SettingsService => {
  const readSnapshot = (): SettingsSnapshot =>
    snapshotOf({
      read: dependencies.readDocument(),
      revision: dependencies.writer.revision.currentRevision(),
      filePath: dependencies.filePath,
      defaults: dependencies.defaults,
      defaultProfileName: dependencies.getDefaultProfileName()
    });

  const precheck = (target: SettingTarget): Precheck => {
    const read = dependencies.readDocument();
    if (read.kind === 'legacy') {
      return {kind: 'refused', outcome: refusedOutcome('legacy-json-config')};
    }
    if (read.kind === 'missing') {
      return {kind: 'refused', outcome: refusedOutcome('config-file-missing')};
    }
    if (read.kind === 'unparseable') {
      return {kind: 'refused', outcome: refusedOutcome('user-config-unparseable')};
    }
    if (read.kind === 'unreadable' || read.kind === 'too-large') {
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
