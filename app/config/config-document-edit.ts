/**
 * @file The pure edit and validation rules the config writer applies.
 *
 * Given a document, an edit, and the caller's guard, this module answers either
 * the edited text or the refusal that stops the write. It touches no file
 * system, so a test can pin the edit, policy, and schema rules directly.
 */
import JSON5 from 'json5';

import {isJsonObject} from '../utils/runtime-guards';
import {validateConfigOptions} from './json5-config';
import {concernsKeyPath} from './key-concerns';
import {sortKeys} from './json5/stringify';
import {
  propertyKey,
  removePropertyAtPath,
  setPropertyAtPath,
  type DocumentEditResult,
  type Json5Document
} from './json5';
import type {ConfigEditRequest, ConfigWriteFailureReason, ConfigWriteGuard} from './config-write-types';

import type {configValidationDiagnostic} from '@shared/types/config';
import type {JsonValue} from '@shared/types/json';

/** A path from the document root to one edited property. */
type ConfigPath = readonly string[];

/** A step that either yields a value or refuses the write. */
type StepOutcome<T> =
  | {readonly kind: 'ok'; readonly value: T}
  | {
      readonly kind: 'refused';
      readonly reason: ConfigWriteFailureReason;
      readonly diagnostics?: readonly configValidationDiagnostic[] | undefined;
    };

/** One edit and the guard that vets it, applied to a loaded document. */
type ConfigEditJob = {
  readonly text: Json5Document;
  readonly edit: ConfigEditRequest;
  readonly guard: ConfigWriteGuard;
};

/** A candidate document and the checks that must pass before writing it. */
type ConfigDiagnosticJob = {
  readonly candidate: JsonValue;
  readonly edit: ConfigEditRequest;
  readonly guard: ConfigWriteGuard;
};

const valueAtPath = (root: JsonValue, segments: ConfigPath): JsonValue | undefined => {
  let current = root;
  for (const segment of segments) {
    if (!isJsonObject(current)) {
      return undefined;
    }
    const child = Object.entries(current).find(([key]) => key === segment)?.[1];
    if (child === undefined) return undefined;
    current = child;
  }
  return current;
};

const concernsPath = (diagnostic: configValidationDiagnostic, keyPath: string): boolean =>
  concernsKeyPath(diagnostic.path, keyPath);

const applyEdit = (text: Json5Document, edit: ConfigEditRequest): DocumentEditResult => {
  const segments = edit.path.map((segment) => propertyKey(segment));
  return edit.kind === 'set' ? setPropertyAtPath(text, segments, edit.value) : removePropertyAtPath(text, segments);
};

export const parseDocument = (text: Json5Document): JsonValue | null => {
  try {
    // `JSON5.parse` produces only JSON5 primitives, arrays, and objects, which
    // is exactly the `JsonValue` union.
    const parsed: JsonValue = JSON5.parse(text);
    return parsed;
  } catch {
    return null;
  }
};

/**
 * Checks the candidate against the intended effect of the edit.
 *
 * A set must round-trip to the same JSON value; a remove must leave no value at
 * the path. Anything else means the edit did not apply as asked.
 */
const editValueMatches = (edit: ConfigEditRequest, appliedValue: JsonValue | undefined): boolean => {
  if (edit.kind === 'set') {
    // The writer spells new values with sorted object keys, so the reparse is
    // compared in the same canonical order rather than the caller's order.
    // Arrays keep their order on both sides, so a reordered array still fails.
    return (
      appliedValue !== undefined && JSON.stringify(sortKeys(appliedValue)) === JSON.stringify(sortKeys(edit.value))
    );
  }
  return appliedValue === undefined;
};

/**
 * Collects the policy and schema diagnostics that block this edit.
 *
 * The file may already be invalid elsewhere (D15); the edit is refused only
 * when it leaves a problem at or below the key it touches, so a user can fix
 * one diagnosed key at a time.
 */
const collectEditDiagnostics = (job: ConfigDiagnosticJob): readonly configValidationDiagnostic[] => {
  const configValue = isJsonObject(job.candidate) ? job.candidate['config'] : {};
  const keyPath = `/${job.edit.path.join('/')}`;
  const schemaDiagnostics = validateConfigOptions(configValue).filter((diagnostic) =>
    concernsPath(diagnostic, keyPath)
  );
  const policyDiagnostics: readonly configValidationDiagnostic[] =
    job.edit.kind === 'set' ? job.guard.checkPolicy(job.edit.path, job.edit.value) : [];
  return [...policyDiagnostics, ...schemaDiagnostics];
};

/** The pure result of applying one edit to a loaded document. */
export type ConfigDocumentEditResult =
  | {readonly kind: 'edited'; readonly text: Json5Document}
  | {
      readonly kind: 'refused';
      readonly reason: ConfigWriteFailureReason;
      readonly diagnostics?: readonly configValidationDiagnostic[] | undefined;
    };

/**
 * Applies one edit and verifies the result without touching the file system.
 *
 * The write path calls this before any I/O, and a test can call it directly to
 * pin the edit, policy, and schema rules without a port.
 *
 * @param text - The document text the edit applies to.
 * @param edit - The set or remove to apply.
 * @param guard - The write-policy check for this edit.
 * @returns The edited document, or the refusal that stops the write.
 *
 * @example
 * ```ts
 * editConfigDocument(json5Document('{config: {}}'), {kind: 'set', path: ['config', 'fontSize'], value: 16}, guard);
 * // {kind: 'edited', text: '{config: {fontSize: 16}}'}
 * ```
 */
export const editConfigDocument = (
  text: Json5Document,
  edit: ConfigEditRequest,
  guard: ConfigWriteGuard
): ConfigDocumentEditResult => {
  const checked = applyCheckedEdit({text, edit, guard});
  if (checked.kind === 'refused') {
    return {kind: 'refused', reason: checked.reason, diagnostics: checked.diagnostics};
  }
  return {kind: 'edited', text: checked.value};
};

/**
 * Applies one edit and verifies the result before it can be written.
 *
 * @param job - The loaded text, the edit, and its guard.
 * @returns The edited document, or the refusal that stops the write.
 */
const applyCheckedEdit = (job: ConfigEditJob): StepOutcome<Json5Document> => {
  const applied = applyEdit(job.text, job.edit);
  if (applied.kind === 'refused') {
    // A missing path is an edit failure for the writer's contract; the other
    // two reasons map directly onto a write failure.
    return {kind: 'refused', reason: applied.reason === 'path-not-found' ? 'edit-failed' : applied.reason};
  }
  const candidate = parseDocument(applied.doc);
  if (candidate === null) {
    return {kind: 'refused', reason: 'edit-failed'};
  }
  if (!editValueMatches(job.edit, valueAtPath(candidate, job.edit.path))) {
    return {kind: 'refused', reason: 'edit-failed'};
  }
  const diagnostics = collectEditDiagnostics({candidate, edit: job.edit, guard: job.guard});
  if (diagnostics.length > 0) {
    return {kind: 'refused', reason: 'not-editable', diagnostics};
  }
  return {kind: 'ok', value: applied.doc};
};
