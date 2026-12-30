/**
 * @file Select Parcel's WebAssembly source map binding for native Windows arm64.
 * The renderer target in run-esbuild awaits registration before importing
 * PostCSS. The Bun plugin then supplies that binding to transitive imports.
 */
import {plugin} from 'bun';

type ParcelBinding = typeof import('@parcel/source-map');

/** Example: shouldRegisterParcelWasm('win32', 'arm64') selects the bundled fallback. */
export const shouldRegisterParcelWasm = (platform: NodeJS.Platform, arch: NodeJS.Architecture) =>
  platform === 'win32' && arch === 'arm64';

const resolveBinding = () => Bun.resolveSync('@parcel/source-map/dist/wasm.js', import.meta.dir);

async function installBinding(wasm: ParcelBinding) {
  await plugin({
    name: 'parcel-source-map-wasm',
    setup(build) {
      build.module('@parcel/source-map', () => ({
        loader: 'object',
        exports: {default: wasm.default, init: wasm.init}
      }));
    }
  });
}

/**
 * Register before importing the PostCSS plugin, which loads Parcel transitively.
 * @example await registerParcelWasm() // subsequent Parcel imports use WebAssembly
 */
export async function registerParcelWasm({resolve = resolveBinding, install = installBinding} = {}) {
  const wasm: ParcelBinding = await import(resolve());
  await wasm.init;
  await install(wasm);
}
