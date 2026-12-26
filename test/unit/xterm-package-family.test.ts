/** @file Guard against loading a second terminal through a legacy renderer alias. */
import {expect, test} from 'bun:test';
import {rendererExternalRequireMap} from '../../build/esbuild/constants';
import manifest from '../../package.json';

test('terminal packages and renderer aliases use a single scoped family', async () => {
  const keys = Object.keys(manifest.dependencies);
  const aliases = Object.entries(rendererExternalRequireMap);
  const names = keys.filter((key) => key.startsWith('@xterm/'));
  expect(names).toContain('@xterm/xterm');
  expect(names).toHaveLength(8);
  expect(names).not.toContain('@xterm/addon-canvas');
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
