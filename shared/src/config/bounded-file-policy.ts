/** @file Shared source-byte admission policy for user configuration files. */
import {boundedReadLength, isWithinSourceLimit} from './bounded-file-proof';

/** The largest source files accepted by the user-file reader and writer. */
export const USER_FILE_MAX_BYTES = {
  config: 1_048_576,
  keybindings: 262_144
} as const;

export type UserFileKind = keyof typeof USER_FILE_MAX_BYTES;

/** A size decision, kept separate from JSON5 parsing and schema validation. */
export type SourceByteAdmission = 'accepted' | 'too-large';

/**
 * Admits a complete UTF-8 source only within its byte ceiling.
 *
 * @example
 * admitSourceBytes(262_145, 'keybindings'); // 'too-large'
 */
export const admitSourceBytes = (byteCount: number, kind: UserFileKind): SourceByteAdmission =>
  isWithinSourceLimit(byteCount, USER_FILE_MAX_BYTES[kind]) ? 'accepted' : 'too-large';

/**
 * Caps the next read at one byte beyond the ceiling, even after short reads.
 *
 * @example
 * nextReadLength(262_144, 'keybindings'); // 1
 */
export const nextReadLength = (consumedBytes: number, kind: UserFileKind): number =>
  boundedReadLength(consumedBytes, USER_FILE_MAX_BYTES[kind]);
