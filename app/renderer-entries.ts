/** @file Resolve browser-only decorator entry points under loaded plugin directories. */
import {lstatSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {getLoadedPluginVersions, getPaths} from './plugins';

/** Example: only a loaded package with a regular renderer.mjs gets an entry. */
export function rendererEntries() {
  const paths = getPaths();
  const versions = getLoadedPluginVersions();
  return [...paths.plugins, ...paths.localPlugins].flatMap((root) => {
    const name = path.basename(root);
    const loaded = versions.find((item) => item.name === name);
    const file = path.join(root, 'renderer.mjs');
    if (!loaded || !lstatSync(file, {throwIfNoEntry: false})?.isFile()) return [];
    return [{name, version: loaded.version ?? null, url: pathToFileURL(file).href}];
  });
}
