/**
 * @file Issue commands to the single original terminal observed by the reflow probe.
 * Both the main trace and the no-sentinel control share these browser operations.
 */
import type {Page} from 'playwright';
import {digest} from '../digest';
import {initialColumns, initialRows, stressChunks} from './oracle';

export const originalPane = '[data-e2e-restore-terminal="original"]';

/** Example: settle(page) allows two animation frames for the last write to paint. */
export function settle(page: Page) {
  return page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

/** Example: resetBuffer(page) starts a fresh 12 by 6 trace, clearing write history. */
export function resetBuffer(page: Page) {
  return page.evaluate(
    ({columns, rows}) => {
      const {term, writes} = globalThis.__baudProbe;
      term.resize(columns, rows);
      term.reset();
      writes.length = 0;
    },
    {columns: initialColumns, rows: initialRows}
  );
}

/** Example: resize(page,9) narrows the original terminal without rewriting the buffer. */
export function resize(page: Page, columns: number) {
  return page.evaluate(({columns, rows}) => globalThis.__baudProbe.term.resize(columns, rows), {
    columns,
    rows: initialRows
  });
}

/** Example: selectPrefix(page) selects abc in the primary buffer. */
export function selectPrefix(page: Page) {
  return page.evaluate(() => globalThis.__baudProbe.term.select(0, 0, 3));
}

/** Example: writeBytes(page,primaryBytes,0) splits the first UTF-8 fixture and returns the write count. */
export async function writeBytes(page: Page, bytes: Uint8Array, cycle = -1) {
  const chunks = cycle < 0 ? [bytes] : stressChunks(bytes, cycle);
  if (digest(Buffer.concat(chunks)) !== digest(bytes)) throw new Error('Chunk schedule changed the input');
  for (const chunk of chunks) {
    await page.evaluate(
      (data) => new Promise<void>((resolve) => globalThis.__baudProbe.term.write(new Uint8Array(data), resolve)),
      [...chunk]
    );
  }
  return chunks.length;
}
