/**
 * @file Identify the publisher of a keybindings temporary file.
 * createTemporaryOwnerResolver parses names for createStaleTemporaryPredicate.
 * At startup the file store removes a candidate only when the local PID probe
 * confirms the publisher is absent. Uncertain probes preserve the file.
 */
import {randomBytes} from 'node:crypto';
import {errorCode} from '../utils/error-code';

/** A temporary file's publisher, represented by its liveness query. */
export type KeybindingsTemporaryOwner = Readonly<{isRunning: () => boolean}>;

// Keep recognizing abandoned counter-based names from earlier releases.
// A fresh nonce prevents a delayed unlink from targeting a reused PID's next write.
/** Example: temporarySiblingName('keys') yields .keys.<pid>.v2-<32 hex digits>.tmp. */
export const temporarySiblingName = (fileName: string) =>
  `.${fileName}.${process.pid}.v2-${randomBytes(16).toString('hex')}.tmp`;

const TEMPORARY_SEQUENCE = /^(?<processId>\d+)\.(?:\d+|v2-[0-9a-f]{32})$/;

/**
 * Whether the publisher process still exists; uncertain probes preserve files.
 *
 * @example
 * processIsRunning(process.pid); // true while this process is running
 */
export const processIsRunning = (
  processId: number,
  probe: (processId: number) => void = (candidate) => process.kill(candidate, 0)
): boolean => {
  try {
    probe(processId);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
};

/**
 * Creates a resolver for temporary siblings belonging to one target name.
 *
 * @example
 * ```ts
 * const ownerOf = createTemporaryOwnerResolver('.keybindings.json5.');
 * ownerOf('.keybindings.json5.4321.1.tmp')?.isRunning(); // checks publisher 4321
 * ```
 */
export const createTemporaryOwnerResolver = (
  temporaryPrefix: string
): ((name: string) => KeybindingsTemporaryOwner | null) => {
  const temporarySuffix = '.tmp';
  return (name) => {
    if (!name.startsWith(temporaryPrefix) || !name.endsWith(temporarySuffix)) {
      return null;
    }
    const sequence = name.slice(temporaryPrefix.length, -temporarySuffix.length);
    const processId = Number(TEMPORARY_SEQUENCE.exec(sequence)?.groups?.processId);
    if (!Number.isSafeInteger(processId) || processId <= 0) {
      return null;
    }
    return {isRunning: () => processIsRunning(processId)};
  };
};

/**
 * Select only recognized files with a confirmed dead publisher.
 * Example: createStaleTemporaryPredicate('.keys.', () => false)('.keys.1.2.tmp') returns true.
 */
export function createStaleTemporaryPredicate(
  prefix: string,
  isRunning: (owner: KeybindingsTemporaryOwner) => boolean = (owner) => owner.isRunning()
) {
  const resolve = createTemporaryOwnerResolver(prefix);
  return (name: string) => {
    const owner = resolve(name);
    if (!owner) return false;
    try {
      return !isRunning(owner);
    } catch {
      return false;
    }
  };
}
