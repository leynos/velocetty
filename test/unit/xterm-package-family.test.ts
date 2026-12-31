/**
 * @file Compare package.json with rendererExternalRequireMap.
 * Reject duplicate legacy packages, missing terminal externals and paths
 * that would fail at startup. Ligatures are bundled in the renderer.
 */
import {expect, test} from 'bun:test';
import {rendererExternalRequireMap} from '../../build/esbuild/constants';
import manifest from '../../package.json';

test('terminal packages and renderer aliases use a single scoped family', async () => {
  const keys = Object.keys(manifest.dependencies);
  const aliases = Object.entries(rendererExternalRequireMap);
  const names = keys.filter((key) => key.startsWith('@xterm/'));
  const external = [
    '@xterm/addon-canvas',
    '@xterm/addon-fit',
    '@xterm/addon-image',
    '@xterm/addon-search',
    '@xterm/addon-unicode11',
    '@xterm/addon-web-links',
    '@xterm/addon-webgl',
    '@xterm/xterm'
  ];
  // Ligatures are bundled separately and must never be a snapshot external.
  expect(names.toSorted()).toEqual([...external, '@xterm/addon-ligatures'].toSorted());
  expect(
    aliases
      .map(([name]) => name)
      .filter((name) => name.startsWith('@xterm/'))
      .toSorted()
  ).toEqual(external);
  const legacy = /^xterm(?:$|-addon-)/;
  expect(keys.filter((key) => legacy.test(key))).toEqual([]);
  expect(aliases.filter(([key]) => legacy.test(key))).toEqual([]);
  for (const [name, file] of aliases) {
    if (!name.startsWith('@xterm/')) continue;
    expect(names).toContain(name);
    expect(file.startsWith('./node_modules/' + name + '/')).toBe(true);
    expect(await Bun.file(file).exists()).toBe(true);
  }
});
