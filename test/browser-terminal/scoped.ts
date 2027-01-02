/**
 * @file Resolve scoped xterm from a separately installed #321 worktree.
 * Only the fixture build sees these aliases. The default 5.3 build stays pinned.
 */
import path from 'node:path';
import type {BunPlugin} from 'bun';

/** Example: scopedPackages('../xterm-six') uses its installed dependencies. */
export function scopedPackages(root: string): BunPlugin {
  const aliases = new Map([
    ['xterm', '@xterm/xterm'],
    ['xterm-addon-fit', '@xterm/addon-fit'],
    ['xterm-addon-webgl', '@xterm/addon-webgl'],
    ['xterm/css/xterm.css', '@xterm/xterm/css/xterm.css']
  ]);
  return {
    name: 'fixture-scoped-xterm',
    setup(build) {
      build.onResolve({filter: /^xterm/}, ({path: specifier}) => {
        const scoped = aliases.get(specifier);
        if (!scoped) throw new Error('Unmapped xterm dependency: ' + specifier);
        return {path: Bun.resolveSync(scoped, path.resolve(root))};
      });
      build.onResolve({filter: /^\.\/fallback$/}, ({importer}) => {
        if (importer === path.join(import.meta.dir, 'entry.tsx'))
          return {path: path.join(import.meta.dir, 'dom-fallback.ts')};
      });
    }
  };
}
