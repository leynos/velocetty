/** @file Injectable Node reader for bounded user-file UTF-8 source bytes. */
import * as fs from 'node:fs';

import {admitSourceBytes, nextReadLength, USER_FILE_MAX_BYTES, type UserFileKind} from './bounded-file-policy';

/** The Node operations the bounded reader owns, injectable for short reads and faults. */
export type BoundedReadFileSystem = Pick<typeof fs, 'openSync' | 'closeSync'> & {
  readonly readSync: (descriptor: number, buffer: Buffer) => number;
  readonly allocateBuffer?: (byteLength: number) => Buffer;
};

/** A complete source or an explicit refusal; filesystem errors still throw. */
export type BoundedUtf8Read =
  | Readonly<{kind: 'text'; text: string; bytes: number}>
  | Readonly<{kind: 'too-large'; observedBytes: number}>;

/** The read port shared by importer, writer, keybindings and watcher. */
export type ReadUserFile = (filePath: string, kind: UserFileKind) => BoundedUtf8Read;

/**
 * Reads at most the ceiling plus one byte before admitting or refusing text.
 *
 * `Buffer.toString('utf8')` retains Node's replacement characters and initial
 * U+FEFF, matching the former `readFileSync(path, 'utf8')` policy. The handle
 * closes on EOF, refusal, and read failure.
 *
 * @example
 * readBoundedUtf8('/home/u/.config/Velocetty/config.json5', 'config');
 */
export const readBoundedUtf8 = (
  filePath: string,
  kind: UserFileKind,
  fileSystem: BoundedReadFileSystem = fs
): BoundedUtf8Read => {
  const allocateBuffer = fileSystem.allocateBuffer ?? Buffer.allocUnsafe;
  const source = allocateBuffer(USER_FILE_MAX_BYTES[kind] + 1);
  const descriptor = fileSystem.openSync(filePath, 'r');
  let bytes = 0;
  try {
    for (;;) {
      const remaining = nextReadLength(bytes, kind);
      const readBuffer = source.subarray(bytes, bytes + remaining);
      const readBytes = fileSystem.readSync(descriptor, readBuffer);
      if (readBytes === 0) {
        return {kind: 'text', text: source.subarray(0, bytes).toString('utf8'), bytes};
      }
      bytes += readBytes;
      if (admitSourceBytes(bytes, kind) === 'too-large') {
        return {kind: 'too-large', observedBytes: bytes};
      }
    }
  } finally {
    fileSystem.closeSync(descriptor);
  }
};

/** Example: utf8ByteCount('é') returns two bytes for a proposed write. */
export const utf8ByteCount = (text: string): number => Buffer.byteLength(text, 'utf8');
