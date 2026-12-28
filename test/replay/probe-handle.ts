/**
 * @file Scope renderer probe handles to one operation, including failed calls.
 * `probe-queries.ts` and `probe-commands.ts` share this boundary so every
 * browser handle is disposed when evaluation succeeds or rejects.
 */
import type {Page} from 'playwright';
import type {Probe} from './probe-lifecycle';

/** Example: withProbe(page, probe => probe.frames.length) releases the handle after reading. */
export async function withProbe<T>(page: Page, read: (probe: Probe) => T | Promise<T>) {
  const handle = await page.evaluateHandle(() => {
    if (!Object.hasOwn(globalThis, '__baudProbe')) throw new Error('Replay probe not installed');
    return globalThis.__baudProbe;
  });
  try {
    return await handle.evaluate(read);
  } finally {
    await handle.dispose();
  }
}
