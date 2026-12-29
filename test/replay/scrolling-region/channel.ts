/** @file Adapt the PTY's block and acknowledgement files to a single-cycle delivery channel. */
import {access, writeFile} from 'node:fs/promises';
import path from 'node:path';

export type PtyChannel = Readonly<{send: (bytes: Uint8Array) => Promise<void>; acknowledged: () => Promise<boolean>}>;

/** Example: only an absent go file confirms that the shell consumed the block. */
export function fileChannel(home: string): PtyChannel {
  const go = path.join(home, 'go');
  return {
    async send(bytes) {
      await writeFile(path.join(home, 'block'), bytes);
      await writeFile(go, '');
    },
    acknowledged: async () => !(await fileExists(go))
  };
}

/** Example: permission errors must not masquerade as PTY acknowledgement. */
export async function fileExists(file: string) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if ('code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}
