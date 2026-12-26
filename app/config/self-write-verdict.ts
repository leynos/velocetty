/**
 * @file Compares the watched config file with the settings writer's record.
 *
 * The comparison is a pure decision over an explicit read: the caller supplies
 * the path, the read port, and the hash the writer recorded. It never reaches
 * for ambient state, so a test can drive every outcome with an in-memory reader
 * and the composition root decides where the read and the hash come from.
 */
import {errorCode} from '../utils/error-code';
import type {ConfigFileSystemPort, ConfigFilePath} from './config-file-write-io';
import type {SelfWriteVerdict} from './import-report';

/** The read surface this module needs. */
export type ConfigReader = Pick<ConfigFileSystemPort, 'readText'>;

/** What one read of the watched file produced. */
type ConfigRead =
  | {readonly kind: 'text'; readonly text: string}
  | {readonly kind: 'missing'}
  | {readonly kind: 'unreadable'};

const readConfigText = (reader: ConfigReader, filePath: ConfigFilePath): ConfigRead => {
  try {
    const result = reader.readText(filePath);
    return result.kind === 'text' ? {kind: 'text', text: result.text} : {kind: 'unreadable'};
  } catch (error) {
    // An absent file is a first run, not a fault, and the reload it triggers is
    // announced anyway; any other failure is named by the caller.
    return errorCode(error) === 'ENOENT' ? {kind: 'missing'} : {kind: 'unreadable'};
  }
};

/** The inputs one comparison needs. */
export type SelfWriteInput = {
  /** The file the watcher saw change. */
  readonly filePath: ConfigFilePath;
  /** The port the comparison reads through. */
  readonly reader: ConfigReader;
  /** The hash the writer recorded, or null when it has written nothing. */
  readonly recordedHash: string | null;
};

/**
 * Compares one file with the writer's record.
 *
 * @param input - The path, the read port, and the recorded hash, plus the pure
 * hash function so the caller owns the encoding.
 * @returns `self-write`, `external`, or `unreadable`.
 *
 * @example
 * ```ts
 * selfWriteVerdict({filePath: cfgPath, reader, recordedHash: hash});
 * ```
 */
export const selfWriteVerdict = (
  input: SelfWriteInput & {readonly hashText: (text: string) => string}
): SelfWriteVerdict => {
  const read = readConfigText(input.reader, input.filePath);
  if (read.kind === 'unreadable') {
    return 'unreadable';
  }
  if (read.kind === 'missing') {
    return 'external';
  }
  return input.recordedHash === input.hashText(read.text) ? 'self-write' : 'external';
};
