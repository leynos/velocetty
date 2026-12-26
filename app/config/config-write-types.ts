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

/**
 * The checks the caller supplies for one edit.
 *
 * A guard may return no diagnostics for a namespace it owns; the plugin
 * runtime's `config.plugins.<id>` write is the only such exemption. The
 * writer still re-parses and validates the whole document, so an exemption
 * cannot make a malformed result reachable.
 */
export type ConfigWriteGuard = {
  readonly checkPolicy: (path: readonly string[], value: JsonValue) => readonly configValidationDiagnostic[];
};

/** Why a write did not happen, in the writer's own vocabulary; the service projects it. */
export type ConfigWriteFailureReason =
  | 'config-file-missing'
  | 'user-config-unparseable'
  | 'config-not-object'
  | 'source-too-large'
  | 'duplicate-key'
  | 'edit-failed'
  | 'not-editable'
  | 'io-error';
