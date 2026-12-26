/** @file Verify Windows arm64 renderer dependencies without V8 snapshot hooks. */
import {expect, test} from 'bun:test';
import {build} from 'esbuild';
import {createRendererExternalsPlugin} from '../../build/esbuild/esbuild-plugins/renderer-externals-plugin';

test('snapshotless renderers bundle virtual dependencies and retain shared React', async () => {
  const result = await build({
    stdin: {contents: "import 'mousetrap'; import 'react';", resolveDir: process.cwd()},
    bundle: true,
    write: false,
    metafile: true,
    plugins: [createRendererExternalsPlugin(false)]
  });
  expect(
    Object.keys(result.metafile.inputs).some(
      (name) => name.endsWith('mousetrap/mousetrap.js') && !name.includes('virtual:')
    )
  ).toBe(true);
  expect(Object.keys(result.metafile.inputs)).toContain('renderer-external-virtual:react');
});
