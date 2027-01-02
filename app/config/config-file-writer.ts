/**
 * @file The single writer for the user's JSON5 config file.
 *
 * Every main-process read-modify-write runs here, as one synchronous critical
 * section: resolve the real path, read fresh, refuse unless the root and
 * `config` are objects, apply one edit, re-parse and compare it with the
 * intended value, confirm the result still loads, and apply the write policy
 * and schema. `config-file-write-io.ts` then replaces the file atomically with
 * the validated text.
 *
 * Node runs that section to completion without interleaving, so two in-process
 * writers cannot lose an update. Only an external editor saving the same key at
 * the same instant can win, and then the watcher reloads the file.
 */

import JSON5 from 'json5';
import {admitSourceBytes} from './bounded-file-policy';
import {utf8ByteCount} from './bounded-utf8-reader';

import {
  asConfigFilePath,
  asConfigFileText,
  writeFileAtomically,
  type ConfigFileSystemPort,
  type ConfigFilePath,
  type ConfigWriteDurability
} from './config-file-write-io';
import {
  json5Document,
  propertyKey,
  removePropertyAtPath,
  setPropertyAtPath,
  type DocumentEditResult,
  type Json5Document
} from './json5';
import {describeError, errorCode} from '../utils/error-code';
import {MAX_ATTEMPTS, classifyWriteFailure, recordFailure, recordRetry} from './config-write-retry';
import {isJsonObject} from '../utils/runtime-guards';
import {editConfigDocument, parseDocument} from './config-document-edit';
import type {ConfigEditRequest, ConfigWriteFailureReason, ConfigWriteGuard} from './config-write-types';

import type {ConfigMetrics} from './config-metrics';
import type {configValidationDiagnostic} from '@shared/types/config';

// The port and the atomic replacement live in `config-file-write-io`; these
// re-exports keep `config-file-writer` the documented surface for callers.
export {sweepTemporaryFiles, TEMPORARY_FILE_PREFIX} from './config-file-write-io';
export {asConfigFilePath, asConfigFileText} from './config-file-write-io';
export type {ConfigFileStat, ConfigFileSystemPort, ConfigFilePath} from './config-file-write-io';
export type {ConfigEditRequest, ConfigWriteFailureReason, ConfigWriteGuard} from './config-write-types';

/** The result of one write. */
export type ConfigWriteOutcome =
  | {
      readonly kind: 'written';
      readonly text: string;
      readonly revision: number;
      readonly durability: ConfigWriteDurability;
    }
  | {
      readonly kind: 'refused';
      readonly reason: ConfigWriteFailureReason;
      readonly diagnostics?: readonly configValidationDiagnostic[];
    };

/** The file ports, clock, and process identity one attempt reaches outside itself. */
export type ConfigWriterPorts = {
  readonly fileSystem: ConfigFileSystemPort;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly platform: NodeJS.Platform;
  readonly processId: () => number;
  /** A token unique among this process's in-flight writes, for the temporary sibling. */
  readonly newWriteToken: () => string;
};

/** The bounded lines and counters a write reports through. */
export type ConfigWriterReporting = {
  readonly log: (message: string) => void;
  /** Counts this writer's retries and unconfirmed durabilities; optional for other callers. */
  readonly metrics?: Pick<ConfigMetrics, 'increment'>;
};

/** The shared revision record only a completed write may advance. */
export type ConfigWriterRevision = {
  readonly nextRevision: () => number;
  readonly currentRevision: () => number;
  readonly recordWrittenText: (text: string) => void;
};

/** Everything the writer needs, with production values supplied by the caller. */
export type ConfigWriterDependencies = {
  readonly ports: ConfigWriterPorts;
  readonly reporting: ConfigWriterReporting;
  readonly revision: ConfigWriterRevision;
};

/** A step that either yields a value or refuses the write. */
type StepOutcome<T> =
  | {readonly kind: 'ok'; readonly value: T}
  | {
      readonly kind: 'refused';
      readonly reason: ConfigWriteFailureReason;
      readonly diagnostics?: readonly configValidationDiagnostic[];
    };

/** The file a write reads and then replaces. */
type ConfigDocumentSource = {
  readonly fileSystem: ConfigFileSystemPort;
  readonly targetPath: ConfigFilePath;
};

const refused = (
  reason: ConfigWriteFailureReason,
  diagnostics?: readonly configValidationDiagnostic[]
): ConfigWriteOutcome => {
  if (diagnostics === undefined) {
    return {kind: 'refused', reason};
  }
  return {kind: 'refused', reason, diagnostics};
};

/** Describes a failed write for the log: an errno and a category, never a message or path. */
const describeFailure = (error: unknown): string => JSON.stringify(describeError(error));

/**
 * Reads the last segment of a config path.
 *
 * @param segments - The path segments.
 * @returns The final segment, or an empty string for an empty path.
 *
 * @example
 * lastPathSegment(['config', 'fontSize']); // 'fontSize'
 */
export const lastPathSegment = (segments: readonly string[]): string => {
  let last = '';
  for (const segment of segments) {
    last = segment;
  }
  return last;
};

/**
 * Reads and parses a candidate document, refusing failure modes the writer
 * cannot edit.
 *
 * @param source - The port and the resolved path to read.
 * @returns The loaded document text, or the refusal that stops the write.
 */
const loadConfigDocument = (source: ConfigDocumentSource): StepOutcome<Json5Document> => {
  const read = source.fileSystem.readText(source.targetPath);
  if (read.kind === 'too-large' || admitSourceBytes(read.bytes, 'config') === 'too-large') {
    return {kind: 'refused', reason: 'source-too-large'};
  }
  const text = json5Document(read.text);
  const root = parseDocument(text);
  if (root === null) {
    return {kind: 'refused', reason: 'user-config-unparseable'};
  }
  if (!isJsonObject(root)) {
    return {kind: 'refused', reason: 'config-not-object'};
  }
  if (!isJsonObject(root.config)) {
    return {kind: 'refused', reason: 'config-not-object'};
  }
  return {kind: 'ok', value: text};
};

/** What one attempt produced before the command edge records it. */
type AttemptResult =
  | {readonly kind: 'written'; readonly text: Json5Document; readonly durability: ConfigWriteDurability}
  | {
      readonly kind: 'refused';
      readonly reason: ConfigWriteFailureReason;
      readonly diagnostics?: readonly configValidationDiagnostic[];
    };

const attemptRefused = (
  reason: ConfigWriteFailureReason,
  diagnostics?: readonly configValidationDiagnostic[]
): AttemptResult => (diagnostics === undefined ? {kind: 'refused', reason} : {kind: 'refused', reason, diagnostics});

/**
 * Runs the whole critical section once, without retrying or recording.
 *
 * Revision allocation, the recorded hash, and the durability counter belong to
 * the command edge, so a failed or retried attempt cannot advance them.
 *
 * @param dependencies - The injected ports and runtime hooks.
 * @param filePath - The config file to edit.
 * @param edit - The edit to apply.
 * @param guard - The write-policy check for this edit.
 * @returns The written text and durability, or a refusal.
 */
const attemptWrite = (
  dependencies: ConfigWriterDependencies,
  filePath: string,
  edit: ConfigEditRequest,
  guard: ConfigWriteGuard
): AttemptResult => {
  const {fileSystem} = dependencies.ports;
  const targetPath = fileSystem.realpath(asConfigFilePath(filePath));
  const loaded = loadConfigDocument({fileSystem, targetPath});
  if (loaded.kind === 'refused') {
    return attemptRefused(loaded.reason);
  }
  const edited = editConfigDocument(loaded.value, edit, guard);
  if (edited.kind === 'refused') {
    return attemptRefused(edited.reason, edited.diagnostics);
  }
  if (admitSourceBytes(utf8ByteCount(edited.text), 'config') === 'too-large') {
    return attemptRefused('source-too-large');
  }
  const durability = writeFileAtomically({
    fileSystem,
    writeToken: dependencies.ports.newWriteToken(),
    targetPath,
    text: asConfigFileText(edited.text),
    platform: dependencies.ports.platform,
    processId: dependencies.ports.processId()
  });
  return {kind: 'written', text: edited.text, durability};
};

/**
 * Records one completed write at the command edge.
 *
 * The revision and the recorded hash change only for a write that reached the
 * file, and an unconfirmed rename is counted and named here rather than inside
 * the critical section.
 */
const recordWritten = (
  dependencies: ConfigWriterDependencies,
  text: Json5Document,
  durability: ConfigWriteDurability
): ConfigWriteOutcome => {
  if (durability === 'unconfirmed') {
    // The rename is visible but the directory fsync failed, so a crash could
    // still lose the text; the line names the condition, never a path.
    dependencies.reporting.metrics?.increment('settingsDurabilityUnconfirmed');
    dependencies.reporting.log('config writer durability=unconfirmed');
  }
  dependencies.revision.recordWrittenText(text);
  return {kind: 'written', text, revision: dependencies.revision.nextRevision(), durability};
};

/** Maps one attempt onto the writer's public outcome. */
const settleAttempt = (dependencies: ConfigWriterDependencies, attempt: AttemptResult): ConfigWriteOutcome =>
  attempt.kind === 'written' ? recordWritten(dependencies, attempt.text, attempt.durability) : attempt;

/**
 * Applies one edit to the config file.
 *
 * A retryable file-system error (`EBUSY`, `EPERM`, `EACCES`) re-runs the whole
 * critical section, because the file may have changed between attempts.
 *
 * @param dependencies - The injected ports and state hooks.
 * @param filePath - The config file to edit.
 * @param edit - The edit to apply.
 * @param guard - The write-policy check for this edit.
 * @returns The written text and revision, or a refusal.
 *
 * @example
 * await writeConfigEdit(dependencies, '/home/me/.config/Hyper/config.json5', {
 *   kind: 'set',
 *   path: ['config', 'fontSize'],
 *   value: 16
 * }, guard);
 */
export const writeConfigEdit = async (
  dependencies: ConfigWriterDependencies,
  filePath: string,
  edit: ConfigEditRequest,
  guard: ConfigWriteGuard
): Promise<ConfigWriteOutcome> => {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return settleAttempt(dependencies, attemptWrite(dependencies, filePath, edit, guard));
    } catch (error) {
      const kind = classifyWriteFailure(error, attempt);
      if (kind === 'missing') {
        return refused('config-file-missing');
      }
      if (kind === 'failed') {
        recordFailure(dependencies, error);
        return refused('io-error');
      }
      await recordRetry(dependencies, error, attempt);
    }
  }
  return refused('io-error');
};

/**
 * Applies one edit without retrying.
 *
 * The plugin runtime persists at start-up, where a retry cannot be awaited;
 * one synchronous critical section still gives the same validation and the
 * same atomic replacement. A retryable failure is reported as `io-error`.
 *
 * @param dependencies - The injected ports and state hooks.
 * @param filePath - The config file to edit.
 * @param edit - The edit to apply.
 * @param guard - The write-policy check for this edit.
 * @returns The written text and revision, or a refusal.
 *
 * @example
 * writeConfigEditSync(dependencies, configPath, {kind: 'remove', path: ['config', 'fontSize']}, guard);
 */
export const writeConfigEditSync = (
  dependencies: ConfigWriterDependencies,
  filePath: string,
  edit: ConfigEditRequest,
  guard: ConfigWriteGuard
): ConfigWriteOutcome => {
  try {
    return settleAttempt(dependencies, attemptWrite(dependencies, filePath, edit, guard));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return refused('config-file-missing');
    }
    dependencies.reporting.log(`config writer failed: ${describeFailure(error)}`);
    return refused('io-error');
  }
};
