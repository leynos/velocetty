/** @file Share imports across hard links while keeping each path's boundary rules. */
import {lstatSync} from 'node:fs';
import path from 'node:path';

/**
 * Cache multiply linked sources during a single checker invocation.
 * Example: two links to view.ts share a parse but retain their own relative imports.
 */
export function cacheLinkedSources<T>(parse: (file: string) => T) {
  const entries = new Map<string, {extension: string; result: T}>();
  return (file: string): T => {
    const {dev, ino, nlink} = lstatSync(file, {bigint: true});
    if (nlink === 1n) return parse(file);
    const key = `${dev}:${ino}`;
    const extension = path.extname(file);
    const entry = entries.get(key);
    if (!entry) {
      const result = parse(file);
      entries.set(key, {extension, result});
      return result;
    }
    // Different extensions can select incompatible TypeScript grammars.
    if (entry.extension !== extension) throw new Error(`Conflicting hard-link source extensions at ${file}`);
    return entry.result;
  };
}
