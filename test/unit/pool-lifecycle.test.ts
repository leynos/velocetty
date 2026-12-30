/**
 * @file Test eviction, resource release and GPU qualification without Electron.
 * Exercise
 * pool-acquisition.ts, pool-cleanup.ts and pool-retry.ts with controlled timings
 * and check pool-driver.ts and pool-recorder.ts against unavailable observations.
 */
import {expect, test} from 'bun:test';
import {environment} from '../testUtils/pool-environment';
import {inspectReleased, retainClosing, verifyCleanup, verifyPendingClose} from '../replay/pool-cleanup';
import type {Page} from 'playwright';
import {synchronizeOwnerAndReadPool, synchronizeOwnerAndReadPoolHandle} from '../replay/pool-commands';
import {watchUnmount, removedDuringUnmount} from '../replay/pool-retry';
import {watchAcquisition} from '../replay/pool-acquisition';
import {requireHardware, type Driver} from '../replay/pool-driver';
import type {PoolWriter} from '../replay/pool-evidence';
import {poolArgs, poolOptions} from '../replay/pool-options';
import {installPoolCapture, type RendererRequestPorts} from '../replay/pool-instrumentation';
import {observeFailure, saveOutcome} from '../replay/pool-recorder';
import {createDescriptorPatcher} from '../replay/pool-descriptor-patch';

const patchPort = () => ({patch: createDescriptorPatcher()});

test('the owner sync-and-read command delegates to its injected pool port', () => {
  const {mounted, pool} = environment();
  const calls: string[] = [];
  const ports: RendererRequestPorts = {
    synchronizeOwnerAndReadPool: (owner) => {
      calls.push(`sync-and-read:${owner.props.uid}`);
      return pool;
    },
    requestAcquisition: () => calls.push('acquisition'),
    detach: () => calls.push('detach'),
    synchronize: () => calls.push('synchronize')
  };

  expect(synchronizeOwnerAndReadPool(mounted, {uid: 'A', ports})).toEqual([pool]);
  expect(calls).toEqual(['sync-and-read:A']);
});

test('a failed owner sync-and-read command restores the capture method', () => {
  const {mounted, contender} = environment();
  const original = contender.ensureWebGLRenderer;
  const instrumentation = installPoolCapture(mounted, {uid: 'C', ...patchPort()});
  contender.syncRendererForVisibility = () => {
    throw new Error('retry setup failed');
  };
  try {
    expect(() => instrumentation.ports.synchronizeOwnerAndReadPool(contender)).toThrow('retry setup failed');
  } finally {
    instrumentation.stop();
  }
  expect(contender.ensureWebGLRenderer).toBe(original);
});

test('a retained pane exposes each leak after disappearing from the mounted list', () => {
  const {mounted, first, pool} = environment();
  const previous = first.ensureWebGLRenderer;
  first.detachWebGLRenderer = () => {
    throw new Error('unexpected detach');
  };
  Object.assign(first, {
    ensureCanvasRenderer: () => {
      throw new Error('unexpected fallback');
    }
  });
  const instrumentation = installPoolCapture(mounted, {uid: 'A', ...patchPort()});
  try {
    const observed = synchronizeOwnerAndReadPool(mounted, {uid: 'A', ports: instrumentation.ports});
    expect(observed[0]).toBe(pool);
    expect(first.ensureWebGLRenderer).not.toBe(previous);
    const retained = retainClosing(mounted, {uid: 'A', pools: observed});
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
  } finally {
    instrumentation.stop();
  }
});

test('retained-resource inspection never synchronizes renderer visibility', () => {
  const {mounted, first, pool} = environment();
  let synchronizationCalls = 0;
  first.syncRendererForVisibility = () => {
    synchronizationCalls += 1;
    throw new Error('Inspection must not synchronize visibility');
  };

  const retained = retainClosing(mounted, {uid: 'A', pools: [pool]});
  const observation = inspectReleased(retained);

  expect(observation).toMatchObject({uid: 'A', owned: true, retainedSlot: true});
  expect(synchronizationCalls).toBe(0);
});

// Playwright unwraps JSHandle arguments before evaluating a function in the page.
// Keep the handles on the underlying objects here so the real callbacks see those values.
function localHandle<T extends object>(value: T, dispose: () => void) {
  return Object.assign(value, {evaluate: async <R>(query: (items: T) => R) => query(value), dispose});
}

test('the handle owner restores the capture method and releases each handle when visibility sync fails', async () => {
  const {mounted, first} = environment();
  const previous = first.ensureWebGLRenderer;
  const released: string[] = [];
  const patch = localHandle(createDescriptorPatcher(), () => released.push('patch'));
  const panes = Object.assign(
    localHandle(mounted, () => released.push('panes')),
    {
      evaluateHandle: async <Arg, Result extends object>(
        query: (items: typeof mounted, argument: Arg) => Result,
        argument: Arg
      ) => localHandle(query(mounted, argument), () => released.push('capture'))
    }
  );
  const page = pageDouble({
    evaluateHandle: async (query: unknown) => (query === createDescriptorPatcher ? patch : panes)
  });
  const failure = new Error('visibility');
  first.syncRendererForVisibility = () => {
    expect(first.ensureWebGLRenderer).not.toBe(previous);
    throw failure;
  };
  await expect(synchronizeOwnerAndReadPoolHandle(page)).rejects.toBe(failure);
  expect(first.ensureWebGLRenderer).toBe(previous);
  expect(released).toEqual(['capture', 'patch', 'panes']);
});

test('a pending retry remains detectable without a live addon', () => {
  const {mounted, contender, pool} = environment();
  contender.webglRetryTimer = 42;
  const retained = retainClosing(mounted, {uid: 'C', pools: [pool]});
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
  expect(options.timeouts).toEqual({
    fitDebounceMs: 500,
    conditionMs: 5000,
    paneOutputMs: 10_000,
    recencyChallengeMs: 5000
  });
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
        observationError: 'Error: no handles',
        failureScreenshotError: 'Error: window closed'
      }
    ]
  ]);
  expect(await observeFailure(async () => [])).toEqual({observed: []});
});

test('refuse to synchronize a hidden owner before it can detach or schedule work', () => {
  const {mounted, first, pool} = environment();
  const addon = first.webglAddon;
  first.isPaneVisible = () => false;
  first.syncRendererForVisibility = () => {
    throw new Error('Unsafe sync');
  };
  const instrumentation = installPoolCapture(mounted, {uid: 'A', ...patchPort()});
  try {
    expect(() => synchronizeOwnerAndReadPool(mounted, {uid: 'A', ports: instrumentation.ports})).toThrow('hidden');
  } finally {
    instrumentation.stop();
  }
  expect(first.webglAddon).toBe(addon);
  expect(pool.has('A')).toBe(true);
  expect(first.webglRetryTimer).toBeNull();
});

test('retain the first successful attachment time even when later observations miss early recovery', () => {
  const {mounted, first} = environment();
  let now = 1450;
  const original = first.ensureWebGLRenderer;
  first.ensureWebGLRenderer = (pool) => {
    original.call(first, pool);
    first.webglLastFailureAt = 0;
    now += 100;
  };
  const before = first.ensureWebGLRenderer;
  const watch = watchAcquisition(mounted, {uid: 'A', ...patchPort(), now: () => now});
  first.syncRendererForVisibility();
  expect(watch.read()).toBeNull();
  first.detachWebGLRenderer();
  first.webglLastFailureAt = 1000;
  now = 1499;
  first.syncRendererForVisibility();
  first.detachWebGLRenderer();
  first.webglLastFailureAt = 1600;
  now = 2200;
  first.syncRendererForVisibility();
  expect(watch.read()).toEqual({uid: 'A', failedAt: 1000, acquiredAt: 1499});
  watch.stop();
  expect(first.ensureWebGLRenderer).toBe(before);
});

for (const caseName of ['cleared', 'expired', 'forgotten']) {
  test(`unmount distinguishes a ${caseName} retry from mere field cleanup`, () => {
    const {mounted, contender, pool} = environment();
    const timer = globalThis.setTimeout(() => {}, 60_000);
    const id = Number(timer);
    contender.webglRetryTimer = id;
    const clear = globalThis.clearTimeout;
    const unmount = () => {
      if (caseName === 'cleared') globalThis.clearTimeout(id);
      contender.webglRetryTimer = null;
    };
    contender.componentWillUnmount = unmount;
    const originalUnmount = contender.componentWillUnmount;
    const retained = retainClosing(mounted, {uid: 'C', pools: [pool]});
    const watch = watchUnmount(retained.pane, patchPort());
    try {
      if (caseName === 'expired') contender.webglRetryTimer = null;
      contender.componentWillUnmount();
      const events = [
        {name: 'pool-unmount-start'},
        {name: 'TimerRemove', args: {data: {timerId: caseName === 'cleared' ? id : id + 1}}},
        {name: 'pool-unmount-end'}
      ];
      const sample = {
        ...inspectReleased(retained),
        cancellation: {
          pendingAtUnmount: watch.evidence.pendingAtUnmount,
          cancelledAtUnmount: removedDuringUnmount(events, watch.evidence.timer)
        }
      };
      if (caseName === 'cleared') verifyPendingClose(sample);
      else expect(() => verifyPendingClose(sample)).toThrow(caseName === 'expired' ? 'expired' : 'did not cancel');
    } finally {
      watch.stop();
      expect(contender.componentWillUnmount).toBe(originalUnmount);
      clear(timer);
    }
    expect(globalThis.clearTimeout).toBe(clear);
    expect(contender.componentWillUnmount).toBe(unmount);
  });
}

test('retained-resource inspection requires one captured pool handle', () => {
  const {mounted, pool} = environment();
  for (const pools of [[], [pool, pool]]) {
    expect(() => retainClosing(mounted, {uid: 'A', pools})).toThrow('No observable live context pool');
  }
});

test('a fallback-only run reports null membership without synchronizing a renderer', () => {
  const {contender} = environment();
  const pools = synchronizeOwnerAndReadPool([contender]);
  const retained = retainClosing([contender], {uid: 'C', pools});
  const sample = inspectReleased(retained);
  expect(sample.owned).toBeNull();
  expect(sample.retainedSlot).toBeNull();
  verifyCleanup(sample, false);
});

test('a failed initialization does not count as an acquired slot', () => {
  const {mounted, contender} = environment();
  contender.webglLastFailureAt = 1000;
  contender.ensureWebGLRenderer = () => {};
  const watch = watchAcquisition(mounted, {uid: 'C', ...patchPort(), now: () => 1499});
  try {
    contender.syncRendererForVisibility();
    expect(watch.read()).toBeNull();
  } finally {
    watch.stop();
  }
});

test('a timer cancellation must occur on the unmounting thread and inside the call', () => {
  const thread = {pid: 1, tid: 2};
  const start = {...thread, name: 'pool-unmount-start'};
  const end = {...thread, name: 'pool-unmount-end'};
  const remove = {...thread, name: 'TimerRemove', args: {data: {timerId: 7}}};
  expect(removedDuringUnmount([start, remove, end], 7)).toBe(true);
  for (const events of [
    [remove, end],
    [start, remove],
    [start, end, remove],
    [remove, start, end],
    [start, {...remove, tid: 3}, end],
    [start, {...remove, pid: 3}, end]
  ]) {
    expect(removedDuringUnmount(events, 7)).toBe(false);
  }
});

function pageDouble(value: unknown): Page {
  // SAFETY: The handle tests use only evaluateHandle and the supplied local handles.
  return value as Page;
}

test('fallback pool capture resolves the child handle before releasing the mounted panes', async () => {
  const calls: string[] = [];
  const child = [null];
  const mounted = {
    evaluate: async () => null,
    evaluateHandle: async () => {
      await Promise.resolve();
      calls.push('resolved');
      return child;
    },
    dispose: async () => {
      calls.push('disposed');
    }
  };
  const page = pageDouble({evaluateHandle: async () => mounted});
  expect(Object.is(await synchronizeOwnerAndReadPoolHandle(page), child)).toBe(true);
  expect(calls).toEqual(['resolved', 'disposed']);
});
