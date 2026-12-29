/** @file Exercise mounted pool recency, retained resources, GPU gating and failed observations. */
import {expect, test} from 'bun:test';
import {WebGLContextPool} from '../../lib/utils/webgl-context-pool';
import {inspectReleased, readPool, retainClosing, verifyCleanup} from '../replay/pool-cleanup';
import {requireHardware, type Driver} from '../replay/pool-driver';
import type {PoolWriter} from '../replay/pool-evidence';
import {poolArgs, poolOptions} from '../replay/pool-launch';
import type {Mounted} from '../replay/pool-mounted';
import {challengeRecency, verifyRecency} from '../replay/pool-recency';
import {observeFailure, saveOutcome} from '../replay/pool-recorder';

function mountedDouble(value: unknown): Mounted {
  // SAFETY: these tests exercise only the mounted renderer methods and resource fields defined below.
  return value as Mounted;
}

function environment(fifo = false) {
  const pool = new WebGLContextPool<Mounted>({maxContexts: 2});
  const create = (uid: string) => {
    const canvas = {parentElement: uid};
    const gl = {canvas, isContextLost: () => false};
    const pane = mountedDouble({
      props: {uid},
      webglRetryTimer: null,
      webglAddon: null,
      syncRendererForVisibility() {
        pane.ensureWebGLRenderer(pool);
      },
      detachWebGLRenderer() {
        pool.release(uid);
        pane.webglAddon = null;
      },
      ensureWebGLRenderer() {
        if (fifo && pool.has(uid)) return;
        pool.acquire(
          uid,
          () => pane,
          (victim) => victim.detachWebGLRenderer()
        );
        pane.webglAddon = addon;
      }
    });
    const addon = mountedDouble({webglAddon: {_renderer: {_gl: gl}}}).webglAddon;
    return pane;
  };
  const mounted = ['A', 'B', 'C'].map((uid) => create(uid));
  const [first, second, contender] = mounted;
  first.syncRendererForVisibility();
  second.syncRendererForVisibility();
  return {mounted, pool, first, second, contender};
}

for (const fifo of [false, true]) {
  test(`after insertion B and refresh A the recency challenge detects FIFO=${fifo}`, async () => {
    const {mounted, contender} = environment(fifo);
    const original = contender.ensureWebGLRenderer;
    const challenge = challengeRecency(mounted);
    contender.syncRendererForVisibility();
    const result = await challenge;
    expect(contender.ensureWebGLRenderer).toBe(original);
    expect(result).toMatchObject({refreshed: 'A', newest: 'B', contender: 'C'});
    if (fifo) {
      expect(result.members).toEqual(['B', 'C']);
      expect(() => verifyRecency(result)).toThrow('Wrong eviction');
    } else {
      expect(result.members).toEqual(['A', 'C']);
      verifyRecency(result);
      expect(() => verifyRecency({...result, attached: ['B', 'C']})).toThrow('disagree');
    }
  });
}

test('a retained pane exposes each leak after disappearing from the mounted list', () => {
  const {mounted, first, pool} = environment();
  const previous = first.ensureWebGLRenderer;
  const observed = readPool(mounted);
  expect(observed).toBe(pool);
  expect(first.ensureWebGLRenderer).toBe(previous);
  const retained = retainClosing(mounted, {uid: 'A', pool: observed});
  mounted.shift();
  expect(() => verifyCleanup(inspectReleased(retained), true)).toThrow('pool entry');
  pool.release('A');
  expect(() => verifyCleanup(inspectReleased(retained), true)).toThrow('renderer');
  first.webglAddon = null;
  expect(() => verifyCleanup(inspectReleased(retained), true)).toThrow('canvas');
  Object.assign(retained.gl?.canvas ?? {}, {parentElement: null});
  first.webglRetryTimer = 1;
  expect(() => verifyCleanup(inspectReleased(retained), true)).toThrow('retry timer');
  first.webglRetryTimer = null;
  const detached = inspectReleased(retained);
  expect(detached).toMatchObject({owned: true, hadContext: true, contextLost: false});
  verifyCleanup(detached, true);
});

test('an exception in visibility synchronization restores the renderer method', () => {
  const {mounted, first} = environment();
  const previous = first.ensureWebGLRenderer;
  first.syncRendererForVisibility = () => {
    throw new Error('visibility');
  };
  expect(() => readPool(mounted)).toThrow('visibility');
  expect(first.ensureWebGLRenderer).toBe(previous);
});

test('a pending retry remains detectable without a live addon', () => {
  const {mounted, contender, pool} = environment();
  contender.webglRetryTimer = 42;
  const retained = retainClosing(mounted, {uid: 'C', pool});
  mounted.pop();
  expect(() => verifyCleanup(inspectReleased(retained), true)).toThrow('retry timer');
  contender.webglRetryTimer = null;
  expect(inspectReleased(retained).hadRetry).toBe(true);
  verifyCleanup(inspectReleased(retained), true);
});

test('hardware mode keeps WebGL mandatory while removing the forced software driver', () => {
  const args = ['out', 'packaged', 'hyper'];
  const options = poolOptions([...args, 'webgl', '6.0', '--hardware-gpu']);
  expect(options.hardwareGPU).toBe(true);
  expect(
    poolArgs(['--no-sandbox', '--use-angle=swiftshader', 'entry'], options.disableGPU, options.hardwareGPU)
  ).toEqual(['--no-sandbox', 'entry']);
  expect(() => poolOptions([...args, 'dom', '6.0', '--hardware-gpu'])).toThrow('require WebGL');
  expect(() => poolOptions([...args, 'webgl', '6.0', '--hardware-gpu', '--disable-gpu'])).toThrow('GPU-disabled');
});

test('hardware mode rejects masked, unrecognized and software drivers even with a WebGL context', () => {
  const driver: Driver = {
    vendor: 'Google Inc. (NVIDIA)',
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090)',
    angle: '',
    webgl: 'enabled',
    liveWebGL2: true,
    webgl2: 'enabled'
  };
  requireHardware(driver);
  requireHardware({...driver, webgl2: null});
  for (const fault of [
    {vendor: null},
    {renderer: null},
    {vendor: 'generic'},
    {renderer: 'unknown'},
    {renderer: 'ANGLE'},
    {renderer: 'Radeon llvmpipe'},
    {angle: 'swiftshader'},
    {webgl: 'disabled'},
    {liveWebGL2: false},
    {webgl: null},
    {webgl2: 'unavailable_software'}
  ])
    expect(() => requireHardware({...driver, ...fault})).toThrow();
});

test('a failing observation and screenshot still preserve the original error in JSON', async () => {
  const calls: unknown[] = [];
  const writer: PoolWriter = {
    screenshot: async () => {
      throw new Error('window closed');
    },
    json: async (name, data) => {
      calls.push([name, data]);
    }
  };
  const observation = await observeFailure(async () => {
    throw new Error('no handles');
  });
  await saveOutcome(writer, {checkpoints: []}, {...observation, error: new Error('bad build')});
  expect(calls).toEqual([
    [
      'failure.json',
      {
        checkpoints: [],
        error: 'Error: bad build',
        observed: null,
        observationError: 'Error: no handles'
      }
    ]
  ]);
  expect(await observeFailure(async () => [])).toEqual({observed: []});
});
