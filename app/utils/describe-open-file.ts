/**
 * @file Describe the kind of an OS-opened file without disclosing filesystem errors.
 * window-bootstrap.ts checks the document and consumes its one-use permission
 * before invoking this main-process adapter.
 */
import type {InspectionResult} from '../open-permissions';
import {stat} from 'node:fs/promises';

import {openFileKind} from './open-file-kind';
import {fileErrorCategory} from '../renderer-warning';

/** Example: a directory yields a described result without executable access. */
export async function describeOpenFile(file: string, inspect = stat): Promise<InspectionResult> {
  try {
    const data = await inspect(file);
    const kind = openFileKind(
      {directory: data.isDirectory(), regular: data.isFile(), executeBit: (data.mode & 0o111) !== 0},
      process.platform
    );
    return {
      kind: 'described' as const,
      directory: kind === 'directory',
      executable: kind === 'executable-file'
    };
  } catch (error) {
    const code = fileErrorCategory(error);
    if (code === 'ENOENT') return {kind: 'missing' as const};
    if (code === 'EACCES' || code === 'EPERM') return {kind: 'denied' as const};
    return {kind: 'unavailable' as const};
  }
}
