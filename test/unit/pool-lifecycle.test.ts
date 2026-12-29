/**
 * @file Test eviction, resource release and GPU qualification without Electron.
 * Drive pool-recency.ts with the real WebGLContextPool and mounted doubles. Exercise
 * pool-acquisition.ts, pool-cleanup.ts and pool-retry.ts with controlled timings
 * and check pool-driver.ts and pool-recorder.ts against unavailable observations.
 */
import {expect, test} from 'bun:test';
import {environment} from '../testUtils/pool-environment';
import {
  inspectReleased,
  synchronizeOwnerAndCapturePool,
  retainClosing,
  verifyCleanup,
  verifyPendingClose
} from '../replay/pool-cleanup';
import {watchUnmount, removedDuringUnmount} from '../replay/pool-retry';
import {watchAcquisition} from '../replay/pool-acquisition';
import {requireHardware, type Driver} from '../replay/pool-driver';
import type {PoolWriter} from '../replay/pool-evidence';
import {poolArgs, poolOptions} from '../replay/pool-options';
import {forceRecencyChallenge, verifyRecency} from '../replay/pool-recency';
import {installPaneInstrumentation, type RendererRequestPorts} from '../replay/pool-instrumentation';
import {observeFailure, saveOutcome} from '../replay/pool-recorder';

function recencyPorts(pool: ReturnType<typeof environment>['pool'], calls: string[] = []): RendererRequestPorts {
  return {
    requestRetry: () => {
      calls.push('retry:C');
      return pool;
    },
    requestAcquisition: (owner, slots) => {
      calls.push(`request:${owner.props.uid}`);
      owner.ensureWebGLRenderer(slots, 'request');
    },
    detach: (owner) => {
      calls.push(`detach:${owner.props.uid}`);
      owner.detachWebGLRenderer();
    },
    synchronize: (owner) => {
      calls.push(`synchronize:${owner.props.uid}`);
      owner.syncRendererForVisibility();
    }
  };
}

for (const fifo of [false, true]) {
  test(`after insertion B and refresh A the recency challenge detects FIFO=${fifo}`, () => {
    const {mounted, pool} = environment(fifo);
    const calls: string[] = [];
    const observer = installPaneInstrumentation(mounted, {request: {kind: 'acquisition', uid: 'C'}});
    try {
      const result = forceRecencyChallenge(mounted, {
        ports: recencyPorts(pool, calls),
        read: () => ({pool}),
        observePassiveRetry: observer.observePassiveRetry
      });
      if (!result) throw new Error('Missing eligible retry');
      expect(result).toMatchObject({refreshed: 'A', newest: 'B', contender: 'C'});
      expect(calls).toEqual(['synchronize:B', 'detach:B', 'request:B', 'synchronize:A', 'request:C']);
      if (fifo) {
        expect(result.members).toEqual(['B', 'C']);
        expect(() => verifyRecency(result)).toThrow('Wrong eviction');
      } else {
        expect(result.members).toEqual(['A', 'C']);
        verifyRecency(result);
        expect(() => verifyRecency({...result, released: false})).toThrow('release newer');
        expect(() => verifyRecency({...result, reinserted: false})).toThrow('reinsert newer');
        expect(() => verifyRecency({...result, attached: ['B', 'C']})).toThrow('disagree');
      }
    } finally {
      observer.stop();
    }
  });
}

test('the pool-capture command delegates synchronization to its injected retry port', () => {
  const {mounted, pool} = environment();
  const calls: string[] = [];
  const ports: RendererRequestPorts = {
    requestRetry: (owner) => {
      calls.push(`retry:${owner.props.uid}`);
      return pool;
    },
    requestAcquisition: () => calls.push('acquisition'),
    detach: () => calls.push('detach'),
    synchronize: () => calls.push('synchronize')
  };

  expect(synchronizeOwnerAndCapturePool(mounted, {uid: 'A', ports})).toEqual([pool]);
  expect(calls).toEqual(['retry:A']);
});

test('the recency challenge respects public eligibility without passively retrying the contender', () => {
  const {mounted, contender, pool} = environment();
  let isEligible = false;
  contender.webglFailureCount = 1;
  contender.canUseWebGLRenderer = () => isEligible;
  const syncCalls: string[] = [];
  contender.syncRendererForVisibility = function () {
    syncCalls.push('retry');
    if (this.canUseWebGLRenderer()) this.ensureWebGLRenderer(pool);
  };
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'capture-pool', uid: 'B'}});

  try {
    expect(forceRecencyChallenge(mounted, instrumentation)).toBeUndefined();
    expect(pool.has('C')).toBe(false);
    expect(syncCalls).toEqual([]);

    isEligible = true;
    const result = forceRecencyChallenge(mounted, instrumentation);
    expect(result).toBeDefined();
    if (!result) throw new Error('Eligible recency challenge did not run');
    verifyRecency(result);
    expect(pool.has('C')).toBe(true);
    expect(syncCalls).toEqual([]);
  } finally {
    instrumentation.stop();
  }
});

test('a failed retry observation restores the contender method', () => {
  const {mounted, contender} = environment();
  const original = contender.ensureWebGLRenderer;
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'capture-pool', uid: 'C'}});
  contender.syncRendererForVisibility = () => {
    throw new Error('retry setup failed');
  };
  try {
    expect(() => instrumentation.ports.requestRetry(contender)).toThrow('retry setup failed');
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
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'capture-pool', uid: 'A'}});
  try {
    const observed = synchronizeOwnerAndCapturePool(mounted, {uid: 'A', ports: instrumentation.ports});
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

test('an exception in visibility synchronization restores the renderer method', () => {
  const {mounted, first} = environment();
  const previous = first.ensureWebGLRenderer;
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'capture-pool', uid: 'A'}});
  first.syncRendererForVisibility = () => {
    throw new Error('visibility');
  };
  expect(() => synchronizeOwnerAndCapturePool(mounted, {uid: 'A', ports: instrumentation.ports})).toThrow('visibility');
  instrumentation.stop();
  expect(first.ensureWebGLRenderer).toBe(previous);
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
  const instrumentation = installPaneInstrumentation(mounted, {request: {kind: 'capture-pool', uid: 'A'}});
  try {
    expect(() => synchronizeOwnerAndCapturePool(mounted, {uid: 'A', ports: instrumentation.ports})).toThrow('hidden');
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
  const watch = watchAcquisition(mounted, 'A', () => now);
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
    const watch = watchUnmount({pane: retained.pane});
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

test('pool inspection rejects a visibility sync that did not expose a unique owner pool', () => {
  const {mounted, pool} = environment();
  for (const pools of [[], [pool, pool]]) {
    expect(() => retainClosing(mounted, {uid: 'A', pools})).toThrow('No observable live context pool');
  }
});

test('a fallback-only run reports null membership without synchronizing a renderer', () => {
  const {contender} = environment();
  const pools = synchronizeOwnerAndCapturePool([contender]);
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
  const watch = watchAcquisition(mounted, 'C', () => 1499);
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

test('retry and acquisition requests are separate injected operations', () => {
  const {mounted, pool, contender} = environment();
  const calls: string[] = [];
  const ports = recencyPorts(pool, calls);
  const before = mounted
    .filter((pane) => pane.webglAddon)
    .map((pane) => pane.props.uid)
    .toSorted();
  expect(ports.requestRetry(contender)).toBe(pool);
  expect(
    mounted
      .filter((pane) => pane.webglAddon)
      .map((pane) => pane.props.uid)
      .toSorted()
  ).toEqual(before);
  expect(pool.has('C')).toBe(false);
  ports.requestAcquisition(contender, pool);
  expect(calls).toEqual(['retry:C', 'request:C']);
  expect(pool.has('C')).toBe(true);
  expect(
    mounted
      .filter((pane) => pool.has(pane.props.uid))
      .map((pane) => pane.props.uid)
      .toSorted()
  ).toEqual(['B', 'C']);
});
