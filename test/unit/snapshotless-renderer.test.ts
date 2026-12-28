/**
 * @file Check renderer initialization separately from synchronous option construction.
 * Both run-esbuild entry paths must choose the correct Parcel binding before
 * loading PostCSS. Real esbuild graphs verify the externals policy for each host.
 */
import {expect, test} from 'bun:test';
import {build} from 'esbuild';
import {createRendererBuildOptions, createRendererTarget} from '../../build/esbuild/run-esbuild';

for (const [platform, arch, needsWasm] of [
  ['win32', 'arm64', true],
  ['win32', 'x64', false],
  ['linux', 'arm64', false],
  ['darwin', 'arm64', false]
] as const) {
  const host = {platform, arch};
  for (const method of ['runOneShot', 'runWatch'] as const) {
    test(`${method} awaits Parcel before PostCSS on ${platform}/${arch}`, async () => {
      const steps: string[] = [];
      const target = createRendererTarget(host, {
        register: async () => {
          await Bun.sleep(1);
          steps.push('registered');
        },
        load: async () => {
          steps.push('loaded');
          // Stop before any renderer output or persistent watch context.
          throw new Error('PostCSS unavailable');
        }
      });
      await expect(target[method]({mode: 'development', rootDir: process.cwd()})).rejects.toThrow(
        'PostCSS unavailable'
      );
      expect(steps).toEqual(needsWasm ? ['registered', 'loaded'] : ['loaded']);
    });
  }
  test(`renderer imports on ${platform}/${arch}`, async () => {
    const options = createRendererBuildOptions('development', process.cwd(), host, {name: 'postcss-test', setup() {}});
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

test('renderer options are synchronous and never initialize Parcel or load PostCSS', async () => {
  const steps: string[] = [];
  const loaded = {
    name: 'ready',
    setup() {
      steps.push('setup');
    },
    register: async () => {
      steps.push('register');
    },
    load: async () => {
      steps.push('load');
      return {name: 'unexpected', setup() {}};
    }
  };
  const options = createRendererBuildOptions('development', process.cwd(), {platform: 'win32', arch: 'arm64'}, loaded);
  await Promise.resolve();
  expect(steps).toEqual([]);
  expect(options).not.toBeInstanceOf(Promise);
  expect(options.plugins?.map(({name}) => name)).toContain('postcss-no-modules');
});
