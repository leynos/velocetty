/** @file Resolve browser-only decorator entry points under loaded plugin directories. */
import {rendererFile} from './plugins-load';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {getLoadedPluginDirectories} from './plugins';

/** Example: only a loaded package with a regular renderer.mjs gets an entry. */
export function rendererEntries(
  warn: (message: string) => void = console.warn,
  inspect?: Parameters<typeof rendererFile>[2]
): Array<{name: string; version: string | null; url: string}> {
  return getLoadedPluginDirectories().flatMap(({root, version}) => {
    const file = rendererFile(root, warn, inspect);
    if (!file) return [];
    return [{name: path.basename(root), version, url: pathToFileURL(file).href}];
  });
}
