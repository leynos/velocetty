/**
 * @file Check renderer initialization separately from synchronous option construction.
 * Both run-esbuild entry paths must choose the correct Parcel binding before
 * loading PostCSS. Real esbuild graphs verify the externals policy for each host.
 */
import {expect, test} from 'bun:test';
import {build} from 'esbuild';
import {createRendererBuildOptions, createRendererTarget} from '../../build/esbuild/run-esbuild';

for (const [platform, arch, needsWasm, skipSnapshot] of [
  ['win32', 'arm64', true, false],
  ['win32', 'x64', false, false],
  ['linux', 'arm64', false, false],
  ['linux', 'arm64', false, true],
  ['darwin', 'arm64', false, false]
] as const) {
  const host = {platform, arch, env: {SKIP_V8_SNAPSHOT_COPY: skipSnapshot ? '1' : '0'}};
  const label = `${platform}/${arch}${skipSnapshot ? ' with stock snapshots' : ''}`;
  const bundleDependencies = needsWasm || skipSnapshot;
  for (const method of ['runOneShot', 'runWatch'] as const) {
    test(`${method} awaits Parcel before PostCSS on ${label}`, async () => {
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
  test(`renderer imports on ${label}`, async () => {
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
      bundleDependencies
    );
    expect(inputs.some((name) => name.startsWith('renderer-external-virtual:') && name.includes('mousetrap'))).toBe(
      !bundleDependencies
    );
    expect(inputs).toContain('renderer-external-virtual:react');
  });
}

test('renderer options defer the supplied PostCSS setup until esbuild runs', async () => {
  let setupCount = 0;
  const options = createRendererBuildOptions(
    'development',
    process.cwd(),
    {platform: 'win32', arch: 'arm64'},
    {
      name: 'ready',
      setup() {
        setupCount += 1;
      }
    }
  );
  expect(setupCount).toBe(0);
  const wrapper = options.plugins?.find(({name}) => name === 'postcss-no-modules');
  if (!wrapper) throw new Error('Renderer options omitted the PostCSS wrapper');
  await build({stdin: {contents: 'export {}'}, write: false, plugins: [wrapper]});
  expect(setupCount).toBe(1);
});
