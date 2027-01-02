/**
 * @file The adapter that turns the config file into the settings read states.
 *
 * The service must not know that a config file is JSON5, nor how a parse error
 * is spelled for the renderer. This adapter owns the file-system reads, the
 * JSON5 parse, the parse-failure diagnostic, and the file-kind classification;
 * the service receives only `FileRead` values.
 */
import JSON5 from 'json5';

import {asConfigFilePath, type ConfigFileSystemPort} from '../config/config-file-writer';
import {isJsonObject} from '../utils/runtime-guards';
import {diagnostic, diagnosticsOf, parseDiagnostics} from './settings-validation';

import type {FileRead} from './file-state';
import type {SettingsFileKind} from './settings-file-kind';
import type {JsonObject, JsonValue} from '@shared/types/json';

/** Everything the reader needs to read one config file. */
export type ConfigDocumentReaderDependencies = {
  readonly filePath: string;
  readonly getRetainedUserValues?: () => JsonObject;
  /** How the file may be treated, decided by the composition root. */
  readonly fileKind: SettingsFileKind;
  readonly fileSystem: ConfigFileSystemPort;
};

/** The reader the settings service receives instead of a file port. */
export type ConfigDocumentReader = {
  readonly read: () => FileRead;
};

/** The read result for a file that exists but cannot be read or stat'ed. */
const unreadableFile = (): FileRead => ({
  kind: 'unreadable',
  diagnostics: [diagnostic('/', 'The config file could not be read.', 'Check the file permissions.')]
});

/** The `config` object a parsed document exposes, or an empty object. */
const userValuesOf = (parsed: JsonValue): JsonObject =>
  isJsonObject(parsed) && isJsonObject(parsed.config) ? parsed.config : {};

/**
 * Builds the one reader for a config file.
 *
 * @param dependencies - The path, its kind, and the file-system port.
 * @returns The reader the service calls for every snapshot and precheck.
 *
 * @example
 * ```ts
 * createConfigDocumentReader({filePath, fileKind: fileKindFor(filePath), fileSystem});
 * ```
 */
export const createConfigDocumentReader = ({
  filePath,
  fileKind,
  getRetainedUserValues,
  fileSystem
}: ConfigDocumentReaderDependencies): ConfigDocumentReader => {
  const resolvedPath = asConfigFilePath(filePath);
  const read = (): FileRead => {
    let isPresent: boolean;
    try {
      isPresent = fileSystem.stat(resolvedPath) !== null;
    } catch {
      // The snapshot must answer with a file state, not throw: the renderer
      // needs the tab and its diagnostic, and a `stat` failure such as EACCES
      // is the same user-visible condition as an unreadable file.
      return unreadableFile();
    }
    if (!isPresent) {
      return {kind: 'missing'};
    }
    let text: string;
    try {
      const result = fileSystem.readText(resolvedPath);
      if (result.kind === 'too-large') {
        return {
          kind: 'too-large',
          userValues: getRetainedUserValues?.() ?? {},
          diagnostics: [diagnostic('/', 'The config file exceeds the source byte limit.', 'Reduce the file size.')]
        };
      }
      text = result.text;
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
    if (fileKind === 'legacy-json') {
      return {kind: 'legacy', userValues};
    }
    // The load path validates the whole raw config, including the top-level
    // plugin and keymap fields. Report every problem here too: returning only
    // the first would hide a key the user is allowed to repair.
    const diagnostics = diagnosticsOf(parsed);
    if (diagnostics.length > 0) {
      return {kind: 'invalid', userValues, diagnostics};
    }
    return {kind: 'ok', userValues};
  };
  return {read};
};
