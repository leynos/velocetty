/** @file Read only the configured window bell and return bounded diagnostics. */
import {fileErrorCategory, type RendererWarning} from './renderer-warning';

/** Example: a missing configuration returns null without consulting the filesystem. */
export async function readWindowBell(
  file: string | null | undefined,
  read: (path: string) => Promise<Uint8Array>,
  warn: RendererWarning
) {
  if (!file) return null;
  try {
    const contents = await read(file);
    return Buffer.from(contents).toString('base64');
  } catch (error) {
    warn('window:bell', fileErrorCategory(error));
    return null;
  }
}
