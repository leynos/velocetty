/** @file Exercise platform selection through the renderer build and actual bundled imports. */
import {expect, test} from 'bun:test';
import {build} from 'esbuild';
import {createRendererBuildOptions} from '../../build/esbuild/run-esbuild';

for (const [platform, arch, needsWasm] of [
  ['win32', 'arm64', true],
  ['win32', 'x64', false],
  ['linux', 'arm64', false],
  ['darwin', 'arm64', false]
] as const) {
  test(`renderer imports and Parcel initialization on ${platform}/${arch}`, async () => {
    const steps: string[] = [];
    const options = await createRendererBuildOptions(
      'development',
      process.cwd(),
      {platform, arch},
      {
        register: async () => {
          await Bun.sleep(1);
          steps.push('registered');
        },
        load: async () => {
          steps.push('loaded');
          return {name: 'postcss-test', setup() {}};
        }
      }
    );
    expect(steps).toEqual(needsWasm ? ['registered', 'loaded'] : ['loaded']);
    const result = await build({
      stdin: {contents: "import 'mousetrap'; import 'react';", resolveDir: process.cwd()},
      bundle: true,
      write: false,
      metafile: true,
      plugins: options.plugins ?? []
    });
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.some((name) => name.endsWith('mousetrap/mousetrap.js') && !name.includes('virtual:'))).toBe(
      needsWasm
    );
    expect(inputs.some((name) => name.startsWith('renderer-external-virtual:') && name.includes('mousetrap'))).toBe(
      !needsWasm
    );
    expect(inputs).toContain('renderer-external-virtual:react');
  });
}
