/**
 * @file The pure mapping from a config read to the renderer's file status.
 *
 * The service performs the read; this module decides what the renderer is told
 * about it. Keeping the mapping separate means the status vocabulary is tested
 * without a port, a parser, or the settings service.
 */
import type {SettingsFileStatus} from '@shared/settings/protocol';
import type {configValidationDiagnostic} from '@shared/types/config';
import type {JsonObject} from '@shared/types/json';

/** What one read of the user's config file produced. */
export type FileRead =
  | {readonly kind: 'missing'}
  | {
      readonly kind: 'too-large';
      readonly diagnostics: readonly configValidationDiagnostic[];
      readonly userValues: JsonObject;
    }
  | {readonly kind: 'unreadable'; readonly diagnostics: readonly configValidationDiagnostic[]}
  | {readonly kind: 'legacy'; readonly userValues: JsonObject}
  | {readonly kind: 'unparseable'; readonly diagnostics: readonly configValidationDiagnostic[]}
  | {
      readonly kind: 'invalid';
      readonly diagnostics: readonly configValidationDiagnostic[];
      readonly userValues: JsonObject;
    }
  | {readonly kind: 'ok'; readonly userValues: JsonObject};

/**
 * Maps a read onto the status the settings tab renders.
 *
 * @param read - What the read produced.
 * @returns The matching file status.
 *
 * @example
 * ```ts
 * fileStatusOf({kind: 'missing'}); // {kind: 'missing'}
 * ```
 */
export const fileStatusOf = (read: FileRead): SettingsFileStatus => {
  switch (read.kind) {
    case 'missing': {
      return {kind: 'missing'};
    }
    case 'legacy': {
      return {kind: 'legacy-json'};
    }
    case 'unparseable': {
      return {kind: 'unparseable', diagnostics: read.diagnostics};
    }
    case 'too-large':
    case 'unreadable': {
      return {kind: 'unreadable', diagnostics: read.diagnostics};
    }
    case 'invalid': {
      return {kind: 'invalid', diagnostics: read.diagnostics};
    }
    case 'ok': {
      return {kind: 'ok'};
    }
  }
};
