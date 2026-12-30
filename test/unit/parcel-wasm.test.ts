/**
 * @file Exercise the real Parcel WebAssembly adapter in an isolated Bun process.
 * PostCSS loads the source map binding transitively. The child verifies that
 * registration supplies a usable map without changing other tests' imports.
 */
import {expect, test} from 'bun:test';

test('PostCSS can load with Parcel WebAssembly source maps', async () => {
  const check = `
    import {registerParcelWasm} from './build/esbuild/parcel-wasm';
    await registerParcelWasm();
    await import('@chialab/esbuild-plugin-postcss');
    const {default: SourceMap} = await import('@parcel/source-map');
    await registerParcelWasm();
    const repeat = await import('@parcel/source-map');
    if (repeat.default !== SourceMap) throw new Error('Repeated registration changed the binding');
    const map = new SourceMap();
    map.addEmptyMap('example.css', 'body {}');
    console.log(SourceMap.name, map.getSources().length);
  `;
  const child = Bun.spawn([process.execPath, '-e', check], {stdout: 'pipe'});
  expect(await child.exited).toBe(0);
  const output = await new Response(child.stdout).text();
  expect(output.trim()).toBe('WasmSourceMap 1');
});
