/** @file Observe a single shell redirect without caching its initial length. */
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

/**
 * Wait for the complete line and return the same measurement that passed.
 * For example, a redirect containing "16 57\n" yields "16 57".
 */
export async function readPtySize(filename: string, wait: typeof waitForCondition): Promise<string> {
  let size = '';
  await wait(
    async () => {
      size = await readRedirect(filename);
      return size.endsWith('\n');
    },
    30_000,
    'Missing shell dimensions'
  );
  return size.trim();
}
