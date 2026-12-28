/**
 * @file Describe the kind of an OS-opened file without disclosing filesystem errors.
 * window-bootstrap.ts checks the document and consumes its one-use permission
 * before invoking this main-process adapter.
 */
import {stat} from 'node:fs/promises';

/** Example: a directory yields {directory: true, executable: false}. */
export async function describeOpenFile(file: string) {
  try {
    const data = await stat(file);
    return {
      directory: data.isDirectory(),
      executable: data.isFile() && (process.platform === 'win32' || (data.mode & 0o111) !== 0)
    };
  } catch {
    return null;
  }
}
