/** @file Select Parcel's bundled WebAssembly bindings on Windows arm64. */
import {plugin} from 'bun';

/** Register before importing the PostCSS plugin, which loads Parcel transitively.
 * @example await registerParcelWasm() // subsequent Parcel imports use WebAssembly
 */
export const registerParcelWasm = async () => {
  const wasm: typeof import('@parcel/source-map') = await import(
    Bun.resolveSync('@parcel/source-map/dist/wasm.js', import.meta.dir)
  );
  await wasm.init;
  await plugin({
    name: 'parcel-source-map-wasm',
    setup(build) {
      build.module('@parcel/source-map', () => ({
        loader: 'object',
        exports: {default: wasm.default, init: wasm.init}
      }));
    }
  });
};
