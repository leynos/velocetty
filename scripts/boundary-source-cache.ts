/** @file Share imports across hard links while keeping each path's boundary rules. */
import {diagnosticField} from './boundary-diagnostic';
import path from 'node:path';

type CacheOptions = {
  readonly identityOf: (file: string) => string;
};

/**
 * Cache physical sources during a single checker invocation.
 * Example: two links to view.ts share a parse but retain their own relative imports.
 *
 * @throws {Error} When paths with one physical identity have conflicting extensions.
 */
export function cacheLinkedSources<T>(parse: (file: string) => T, {identityOf}: CacheOptions) {
  const entries = new Map<string, {extension: string; result: T}>();
  return (file: string): T => {
    const key = identityOf(file);
    const extension = path.extname(file);
    const entry = entries.get(key);
    if (!entry) {
      const result = parse(file);
      entries.set(key, {extension, result});
      return result;
    }
    // Different extensions can select incompatible TypeScript grammars.
    if (entry.extension !== extension)
      throw new Error(`Conflicting hard-link source extensions at ${diagnosticField(file)}`);
    return entry.result;
  };
}
