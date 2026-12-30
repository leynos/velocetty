/** @file `make typecheck` enforces the renderer contracts. Bun checks the initialized plugin at runtime. */
import {expect, test} from 'bun:test';
import type {Plugin} from 'esbuild';

import type {createRendererExternalsPlugin} from '../../build/esbuild/esbuild-plugins/renderer-externals-plugin';
import {initializeRendererPostcss, type createRendererBuildOptions} from '../../build/esbuild/run-esbuild';

type Options = Parameters<typeof createRendererBuildOptions>;
type Externals = Parameters<typeof createRendererExternalsPlugin>[0];
type Initialization = Parameters<typeof initializeRendererPostcss>;
type Host = {platform: 'win32'; arch: 'arm64'};
type Accepts<Contract, Input extends Contract> = Input;

export type RendererContracts = [
  Accepts<Options, ['production', '.', Host, Plugin]>,
  Accepts<Externals, {snapshotDependencies: 'bundle'}>,
  Accepts<Externals, {snapshotDependencies: 'external'}>,
  // @ts-expect-error Options must receive the initialized PostCSS plugin.
  Accepts<Options, ['production', '.', Host]>,
  // @ts-expect-error A snapshot policy must be one of the supported strategies.
  Accepts<Externals, {snapshotDependencies: 'auto'}>,
  // @ts-expect-error Host selection requires both platform and architecture.
  Accepts<Initialization, [{platform: 'win32'}]>,
  // @ts-expect-error Loading a plugin alone omits the required registration step.
  Accepts<Initialization, [Host, {load: () => Promise<Plugin>}]>
];

test('renderer initialization returns the plugin supplied by the loader', async () => {
  const plugin: Plugin = {name: 'postcss', setup() {}};
  const initialized = await initializeRendererPostcss(
    {platform: 'win32', arch: 'arm64'},
    {register: async () => {}, load: async () => plugin}
  );
  expect(initialized).toBe(plugin);
});
