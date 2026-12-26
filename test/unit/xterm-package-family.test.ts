/**
 * @file Compare package.json with rendererExternalRequireMap.
 * All scoped terminal imports must resolve for bundling. Reject legacy
 * packages and aliases that would load a second terminal at startup.
 */
import {expect, test} from 'bun:test';
import {rendererExternalRequireMap} from '../../build/esbuild/constants';
import manifest from '../../package.json';

test('terminal packages and renderer aliases use a single scoped family', () => {
  const keys = Object.keys(manifest.dependencies);
  const aliases = Object.entries(rendererExternalRequireMap);
  const names = keys.filter((key) => key.startsWith('@xterm/'));
  expect(names.toSorted()).toEqual([
    '@xterm/addon-fit',
    '@xterm/addon-image',
    '@xterm/addon-ligatures',
    '@xterm/addon-progress',
    '@xterm/addon-search',
    '@xterm/addon-unicode11',
    '@xterm/addon-web-links',
    '@xterm/addon-webgl',
    '@xterm/xterm'
  ]);
  for (const name of names) expect(Bun.resolveSync(name, import.meta.dir).replaceAll('\\', '/')).toContain(name);
  expect(names).not.toContain('@xterm/addon-canvas');
  const legacy = /^xterm(?:$|-addon-)/;
  expect(keys.filter((key) => legacy.test(key))).toEqual([]);
  expect(aliases.filter(([key]) => legacy.test(key))).toEqual([]);
  expect(aliases.filter(([name]) => name.startsWith('@xterm/'))).toEqual([]);
  expect(manifest.dependencies['@xterm/xterm']).toBe('^6.0.0');
});
