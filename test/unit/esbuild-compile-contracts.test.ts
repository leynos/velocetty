/** @file Pin renderer build contracts during type checking without running esbuild. */
import {expect, test} from 'bun:test';
import type {Plugin} from 'esbuild';

import type {createRendererExternalsPlugin} from '../../build/esbuild/esbuild-plugins/renderer-externals-plugin';
import type {createRendererBuildOptions, initializeRendererPostcss} from '../../build/esbuild/run-esbuild';

const host = {platform: 'win32', arch: 'arm64'} as const;
const plugin: Plugin = {name: 'postcss', setup() {}};

type Options = Parameters<typeof createRendererBuildOptions>;
type Externals = Parameters<typeof createRendererExternalsPlugin>[0];
type Initialization = Parameters<typeof initializeRendererPostcss>;

const initialized: Options = ['production', '.', host, plugin];
const bundled: Externals = {snapshotDependencies: 'bundle'};
const external: Externals = {snapshotDependencies: 'external'};
const ports: Initialization = [host, {register: async () => {}, load: async () => plugin}];

// @ts-expect-error Options must receive the initialized PostCSS plugin.
const missingPlugin: Options = ['production', '.', host];
// @ts-expect-error A snapshot policy must be one of the supported strategies.
const unknownPolicy: Externals = {snapshotDependencies: 'auto'};
// @ts-expect-error Host selection requires both platform and architecture.
const incompleteHost: Initialization = [{platform: 'win32'}];
// @ts-expect-error Loading a plugin alone omits the required registration step.
const incompletePorts: Initialization = [host, {load: async () => plugin}];

test('compile-time renderer controls differ only in the rejected inputs', () => {
  expect(missingPlugin).toHaveLength(initialized.length - 1);
  expect([bundled, external]).not.toContainEqual(unknownPolicy);
  expect(incompleteHost[0]).not.toHaveProperty('arch');
  expect(incompletePorts[1]).not.toHaveProperty('register');
  expect(ports[1]).toHaveProperty('register');
});
