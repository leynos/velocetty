/**
 * @file Describe the kind of an OS-opened file without disclosing filesystem errors.
 * window-bootstrap.ts checks the document and consumes its one-use permission
 * before invoking this main-process adapter.
 */
import type {InspectionResult} from '../open-permissions';
import {stat} from 'node:fs/promises';

import {fileErrorCategory} from '../renderer-warning';

/** Example: a directory yields a described result without executable access. */
export async function describeOpenFile(file: string, inspect = stat): Promise<InspectionResult> {
  try {
    const data = await inspect(file);
    return {
      kind: 'described' as const,
      directory: data.isDirectory(),
      executable: data.isFile() && (process.platform === 'win32' || (data.mode & 0o111) !== 0)
    };
  } catch (error) {
    const code = fileErrorCategory(error);
    if (code === 'ENOENT') return {kind: 'missing' as const};
    if (code === 'EACCES' || code === 'EPERM') return {kind: 'denied' as const};
    return {kind: 'unavailable' as const};
  }
}
