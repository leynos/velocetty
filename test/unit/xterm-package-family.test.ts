/** @file Guard against loading a second terminal through a legacy renderer alias. */
import {expect, test} from 'bun:test';
import {rendererExternalRequireMap} from '../../build/esbuild/constants';
import manifest from '../../package.json';

test('terminal packages and renderer aliases use a single scoped family', () => {
  const keys = Object.keys(manifest.dependencies);
  const aliases = Object.entries(rendererExternalRequireMap);
  const names = keys.filter((key) => key.startsWith('@xterm/'));
  expect(names).toContain('@xterm/xterm');
  expect(names).toContain('@xterm/addon-progress');
  expect(names).toHaveLength(9);
  expect(names).not.toContain('@xterm/addon-canvas');
  const legacy = /^xterm(?:$|-addon-)/;
  expect(keys.filter((key) => legacy.test(key))).toEqual([]);
  expect(aliases.filter(([key]) => legacy.test(key))).toEqual([]);
  expect(aliases.filter(([name]) => name.startsWith('@xterm/'))).toEqual([]);
  expect(manifest.dependencies['@xterm/xterm']).toBe('^6.0.0');
});
