/**
 * @file The writer's edit, guard, and failure vocabulary.
 *
 * Kept apart from the writer and the pure edit so both can depend on the
 * vocabulary without depending on each other or on the IPC protocol.
 */
import type {configValidationDiagnostic} from '@shared/types/config';
import type {JsonValue} from '@shared/types/json';

/** One edit the writer may apply. */
export type ConfigEditRequest =
  | {readonly kind: 'set'; readonly path: readonly string[]; readonly value: JsonValue}
  | {readonly kind: 'remove'; readonly path: readonly string[]};

/** The checks the caller supplies for one edit. */
export type ConfigWriteGuard = {
  readonly checkPolicy: (path: readonly string[], value: JsonValue) => readonly configValidationDiagnostic[];
};

/** Why a write did not happen, in the writer's own vocabulary; the service projects it. */
export type ConfigWriteFailureReason =
  | 'config-file-missing'
  | 'user-config-unparseable'
  | 'user-config-unreadable'
  | 'user-config-invalid'
  | 'legacy-json-config'
  | 'not-editable'
  | 'duplicate-key'
  | 'config-not-object'
  | 'edit-failed'
  | 'read-only'
  | 'io-error';
