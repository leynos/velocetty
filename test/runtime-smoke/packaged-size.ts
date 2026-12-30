/** @file Compare fresh shell redirects against a stable terminal grid. */
import {readFile} from 'node:fs/promises';
import type {waitForCondition} from '../e2e/terminal-restore-probe';

async function readRedirect(filename: string): Promise<string> {
  try {
    // Bash creates an empty file before stty writes. Reusing a BunFile across
    // polls can retain that zero length even after the child has finished.
    return await readFile(filename, 'utf8');
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if ('code' in error && error.code === 'ENOENT') return '';
    throw error;
  }
}

interface Measurement {
  readonly grid: () => Promise<string>;
  readonly redirect: (attempt: number) => Promise<string>;
  readonly wait: typeof waitForCondition;
}

/**
 * Require one complete stty line bracketed by the same grid dimensions.
 * For example, if startup fitting changes 16×57 to 16×62 during the command,
 * issue another command to a fresh path within the same polling deadline.
 */
export async function readPtySize({grid, redirect, wait}: Measurement): Promise<string> {
  let attempt = 0;
  const start = async () => ({before: await grid(), filename: await redirect(attempt++)});
  let pending = await start();
  let size = '';
  await wait(
    async () => {
      const line = await readRedirect(pending.filename);
      if (!line.endsWith('\n')) return false;
      size = line.trim();
      const after = await grid();
      // More than one refit can happen while Bash is running stty. Only a
      // stable pair of observations gives us an exact size to compare.
      if (pending.before !== after) {
        pending = await start();
        return false;
      }
      if (size !== after) throw new Error('PTY and terminal dimensions disagree');
      return true;
    },
    30_000,
    'Missing stable shell dimensions'
  );
  return size;
}
