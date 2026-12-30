/**
 * @file Identify the active WebGL context without allocating an extra pool slot.
 * context-pool.ts combines Electron feature status from the launch.ts probe with
 * the live device exposed through pool-mounted.ts. Reject software and unknown
 * drivers before an opt-in hardware trial can count as physical GPU evidence.
 */
import assert from 'node:assert/strict';
import type {Probe} from './launch';
import {withMounted} from './pool-mounted';

export type Driver = {
  renderer: string | null;
  vendor: string | null;
  angle: string;
  webgl: string | null;
  webgl2: string | null;
  liveWebGL2: boolean;
};

function accelerated({webgl, webgl2, liveWebGL2}: Driver) {
  // Some Chromium versions expose only the combined WebGL feature status.
  const supported = webgl2 === null || webgl2 === 'enabled';
  return liveWebGL2 && webgl === 'enabled' && supported;
}

function recognizedHardware(renderer: string) {
  return /\b(?:GeForce|Quadro|Radeon|Intel(?:\(R\))? (?:UHD|HD|Iris|Arc)|Apple M\d|RTX|GTX)\b/i.test(renderer);
}

function recognizedVendor(vendor: string) {
  return /\b(?:NVIDIA|AMD|Intel|Apple|ATI)\b/i.test(vendor);
}

function softwareDriver(driver: Driver) {
  const software = /swiftshader|llvmpipe|softpipe|software|basic render|warp|lavapipe|virgl|virtualbox|unknown/i;
  return software.test([driver.vendor, driver.renderer, driver.angle].join(' '));
}

/** Example: reject a SwiftShader fallback even when Chromium reports WebGL enabled. */
export function requireHardware(driver: Driver) {
  const {renderer, vendor} = driver;
  assert.ok(renderer && vendor, 'Missing unmasked WebGL driver');
  assert.ok(accelerated(driver), 'Hardware WebGL is not enabled');
  assert.ok(!softwareDriver(driver), 'Software or unknown WebGL driver');
  assert.ok(recognizedVendor(vendor), 'Unrecognized WebGL vendor');
  assert.ok(recognizedHardware(renderer), 'Unrecognized WebGL device');
}

/** Example: record SwiftShader or the unmasked GPU used by the current terminal. */
export async function readDriver({page, app}: Probe): Promise<Driver> {
  const status = await app.evaluate(({app: electron}) => {
    const features: Partial<Electron.GPUFeatureStatus> = electron.getGPUFeatureStatus();
    return {
      angle: electron.commandLine.getSwitchValue('use-angle'),
      webgl: features.webgl ?? null,
      webgl2: features.webgl2 ?? null
    };
  });
  const context = await withMounted(page, (mounted) => {
    const gl = mounted.find((pane) => pane.webglAddon)?.webglAddon?._renderer?._gl;
    if (!gl) throw new Error('No mounted WebGL device');
    const liveWebGL2 = gl instanceof WebGL2RenderingContext && !gl.isContextLost();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    if (!info) return {liveWebGL2, renderer: null, vendor: null};
    return {
      liveWebGL2,
      renderer: String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)),
      vendor: String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL))
    };
  });
  return {...status, ...context};
}
