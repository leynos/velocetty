/**
 * @file Check platform selection and failure propagation in the Parcel binding adapter.
 * The renderer entry uses this decision before loading PostCSS. A missing or
 * rejected binding must stop initialization before Bun installs the plugin.
 */
import {expect, test} from 'bun:test';
import {registerParcelWasm, shouldRegisterParcelWasm} from '../../build/esbuild/parcel-wasm';

test.each([
  ['win32', 'arm64', true],
  ['win32', 'x64', false],
  ['linux', 'arm64', false],
  ['darwin', 'arm64', false]
] as const)('selects Parcel WebAssembly on %s/%s only when needed', (platform, arch, enabled) => {
  expect(shouldRegisterParcelWasm(platform, arch)).toBe(enabled);
});

test('a missing Parcel binding aborts registration with the resolver diagnostic', async () => {
  const missing = '@parcel/source-map/dist/missing-wasm.js';
  const resolve = () => Bun.resolveSync(missing, import.meta.dir);
  await expect(registerParcelWasm({resolve})).rejects.toThrow('@parcel/source-map');
});

test('a rejected WebAssembly initializer prevents registration', async () => {
  let installed = false;
  const install = async () => {
    installed = true;
  };
  const binding = 'export const init = Promise.reject(new Error("Parcel init failed"))';
  const resolve = () => `data:text/javascript;base64,${btoa(binding)}`;
  await expect(registerParcelWasm({resolve, install})).rejects.toThrow('Parcel init failed');
  expect(installed).toBe(false);
});
