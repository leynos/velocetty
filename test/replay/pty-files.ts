/**
 * @file Supply the disposable replay PTY with CLI-owned filesystem operations.
 * cli.ts supplies this adapter to pty.ts so unit tests can model the file handshake without a live shell.
 */
import {copyFile, readFile, symlink, writeFile} from 'node:fs/promises';

export type PtyFiles = {
  copyFile: (source: URL, destination: string) => Promise<void>;
  symlink: (source: string, destination: string) => Promise<void>;
  writeFile: (destination: string, data: string | Buffer) => Promise<void>;
  readText: (source: string) => Promise<string>;
  exists: (source: string) => Promise<boolean>;
  executablePath: string;
};

/** Example: localPtyFiles.exists('go') checks the disposable profile's handshake. */
export const localPtyFiles: PtyFiles = {
  copyFile,
  symlink,
  writeFile,
  readText: (source) => readFile(source, 'utf8'),
  exists: (source) => Bun.file(source).exists(),
  executablePath: process.execPath
};
