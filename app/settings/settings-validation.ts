/**
 * @file The settings service's pure validation of one parsed config document.
 *
 * The load path and the read path ask the same questions of a document: is the
 * root an object, are the plugin lists the right shape, and does the `config`
 * object satisfy the schema? This module owns those answers, so the service
 * only decides what a diagnostic list means for the file's state.
 */
import {isKeymapConfig, isStringArray, validateConfigOptions} from '../config/json5-config';
import {isJsonObject} from '../utils/runtime-guards';

import type {configValidationDiagnostic} from '@shared/types/config';
import type {JsonObject, JsonValue} from '@shared/types/json';

/** Builds one diagnostic, so every message keeps the same three fields. */
export const diagnostic = (path: string, message: string, suggestedFix: string): configValidationDiagnostic => ({
  path,
  message,
  suggestedFix
});

/** Turns a parse failure into the one diagnostic the renderer can show. */
export const parseDiagnostics = (error: unknown): readonly configValidationDiagnostic[] => [
  diagnostic(
    '/',
    error instanceof Error ? error.message : 'The config file could not be parsed.',
    'Fix the JSON5 syntax and save the file.'
  )
];

/** One top-level field check: a diagnostic, or null when the field is valid. */
type RawFieldCheck = (parsed: JsonObject) => configValidationDiagnostic | null;

const configFieldProblem: RawFieldCheck = (parsed) =>
  Object.hasOwn(parsed, 'config') && !isJsonObject(parsed['config'])
    ? diagnostic('/config', 'Expected `config` to be an object.', 'Set `config` to an object value.')
    : null;

const stringArrayProblem =
  (field: 'plugins' | 'localPlugins'): RawFieldCheck =>
  (parsed) =>
    Object.hasOwn(parsed, field) && !isStringArray(parsed[field])
      ? diagnostic(
          `/${field}`,
          `Expected \`${field}\` to be an array of strings when present.`,
          `Set \`${field}\` to an array of plugin names, for example ['plugin-name'].`
        )
      : null;

const keymapFieldProblem: RawFieldCheck = (parsed) =>
  Object.hasOwn(parsed, 'keymaps') && !isKeymapConfig(parsed['keymaps'])
    ? diagnostic(
        '/keymaps',
        'Expected `keymaps` values to be strings or string arrays when present.',
        'Set `keymaps` entries to keybinding strings or string arrays.'
      )
    : null;

/** Every top-level field the load path checks, in one list. */
export const RAW_FIELD_CHECKS: readonly RawFieldCheck[] = [
  configFieldProblem,
  stringArrayProblem('plugins'),
  stringArrayProblem('localPlugins'),
  keymapFieldProblem
];

/** Every top-level field the load path checks, in one diagnostic list. */
export const topLevelDiagnostics = (parsed: JsonValue): readonly configValidationDiagnostic[] => {
  if (!isJsonObject(parsed)) {
    return [diagnostic('/', 'Expected config payload to be an object.', 'Set the root config value to an object.')];
  }
  const problems: configValidationDiagnostic[] = [];
  for (const check of RAW_FIELD_CHECKS) {
    const problem = check(parsed);
    if (problem !== null) {
      problems.push(problem);
    }
  }
  return problems;
};

/** The complete diagnostic list, including every `config` schema issue. */
export const diagnosticsOf = (parsed: JsonValue): readonly configValidationDiagnostic[] => {
  const problems = [...topLevelDiagnostics(parsed)];
  if (isJsonObject(parsed) && isJsonObject(parsed['config'])) {
    problems.push(...validateConfigOptions(parsed['config']));
  }
  return problems;
};
