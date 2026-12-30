/** @file Exercise recency, eligibility and stale ownership with injected renderer ports. */
import {expect, test} from 'bun:test';
import {environment} from '../testUtils/pool-environment';
import {
  eligibleRecencyParticipants,
  forceRecencyChallenge,
  performRecencyChallenge,
  runRecencyChallenge,
  verifyRecency
} from '../replay/pool-recency';
import {installPoolCapture, type RendererRequestPorts} from '../replay/pool-instrumentation';
import {installPassiveRetry} from '../replay/pool-passive-retry';
import {createDescriptorPatcher} from '../replay/pool-descriptor-patch';
import {readMounted} from '../replay/pool-mounted';
import type {Page} from 'playwright';
import type {waitForCondition} from '../testUtils/wait-for-condition';

const patchPort = () => ({patch: createDescriptorPatcher()});
const passiveRetry = () => installPassiveRetry(patchPort());

function recencyPorts(pool: ReturnType<typeof environment>['pool'], calls: string[] = []): RendererRequestPorts {
  return {
    synchronizeOwnerAndReadPool: (owner) => {
      calls.push(`synchronize:${owner.props.uid}`);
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
    const result = forceRecencyChallenge(mounted, {
      instrumentation: {uid: 'B', ports: recencyPorts(pool, calls)},
      passiveRetry: passiveRetry()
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
  });
}

test('read-only eligibility can be polled before one recency command executes', () => {
  const {mounted, pool} = environment();
  const calls: string[] = [];
  const participants = {older: 'A', newer: 'B', contender: 'C'};

  for (let attempt = 0; attempt < 3; attempt++) {
    expect(eligibleRecencyParticipants(mounted)).toEqual(participants);
    expect(calls).toEqual([]);
    expect(pool.has('A')).toBe(true);
    expect(pool.has('B')).toBe(true);
    expect(pool.has('C')).toBe(false);
  }

  const result = performRecencyChallenge(mounted, {
    participants,
    instrumentation: {uid: 'B', ports: recencyPorts(pool, calls)},
    passiveRetry: passiveRetry()
  });

  if (!result) throw new Error('Eligible recency challenge did not execute');
  verifyRecency(result);
  expect(calls).toEqual(['synchronize:B', 'detach:B', 'request:B', 'synchronize:A', 'request:C']);
  expect(calls.filter((call) => call === 'synchronize:B')).toHaveLength(1);
});

test('read-only structural eligibility preserves cooldown state', () => {
  const {mounted, contender} = environment();
  Object.assign(contender, {
    webglFailureCount: 1,
    webglLastFailureAt: 1000,
    webglCooldownMs: 500,
    webglFailureThreshold: 3,
    webglFailureDecayMs: 15_000
  });

  expect(eligibleRecencyParticipants(mounted)).toEqual({
    older: 'A',
    newer: 'B',
    contender: 'C'
  });
  expect(contender.webglFailureCount).toBe(1);
  expect(contender.webglLastFailureAt).toBe(1000);
});

test('a cooldown-blocked passive retry is reported as skipped, not attempted', () => {
  const {mounted, contender, pool} = environment();
  const calls: string[] = [];
  Object.assign(contender, {
    webglFailureCount: 1,
    webglLastFailureAt: 1000,
    webglCooldownMs: 500,
    webglFailureThreshold: 3,
    webglFailureDecayMs: 15_000,
    webglRetryState: {pending: true}
  });
  contender.canUseWebGLRenderer = () => false;
  contender.retryWebGLRenderer = () => {
    calls.push('retry');
  };
  contender.syncRendererForVisibility = () => {
    calls.push('passive-sync');
  };

  const result = forceRecencyChallenge(mounted, {
    instrumentation: {uid: 'B', ports: recencyPorts(pool)},
    passiveRetry: passiveRetry()
  });

  if (!result) throw new Error('Visible panes should remain structurally eligible during cooldown');
  expect(result.passive).toMatchObject({
    supported: true,
    attempted: false,
    reason: 'not-eligible'
  });
  expect(calls).toEqual([]);
});

test('the recency challenge respects visibility without passively retrying the contender', () => {
  const {mounted, contender, pool} = environment();
  let isVisible = false;
  contender.isPaneVisible = () => isVisible;
  const syncCalls: string[] = [];
  contender.syncRendererForVisibility = function () {
    syncCalls.push('retry');
    if (this.canUseWebGLRenderer()) this.ensureWebGLRenderer(pool);
  };
  const instrumentation = installPoolCapture(mounted, {uid: 'B', ...patchPort()});
  const challenge = {instrumentation, passiveRetry: passiveRetry()};

  try {
    expect(eligibleRecencyParticipants(mounted)).toBeUndefined();
    expect(forceRecencyChallenge(mounted, challenge)).toBeUndefined();
    expect(pool.has('C')).toBe(false);
    expect(syncCalls).toEqual([]);

    isVisible = true;
    expect(eligibleRecencyParticipants(mounted)).toEqual({older: 'A', newer: 'B', contender: 'C'});
    const result = forceRecencyChallenge(mounted, challenge);
    expect(result).toBeDefined();
    if (!result) throw new Error('Eligible recency challenge did not run');
    verifyRecency(result);
    expect(pool.has('C')).toBe(true);
    expect(syncCalls).toEqual([]);
  } finally {
    instrumentation.stop();
  }
});

test('pool synchronization and acquisition requests are separate injected operations', () => {
  const {mounted, pool, contender} = environment();
  const calls: string[] = [];
  const ports = recencyPorts(pool, calls);
  const before = mounted
    .filter((pane) => pane.webglAddon)
    .map((pane) => pane.props.uid)
    .toSorted();
  expect(ports.synchronizeOwnerAndReadPool(contender)).toBe(pool);
  expect(
    mounted
      .filter((pane) => pane.webglAddon)
      .map((pane) => pane.props.uid)
      .toSorted()
  ).toEqual(before);
  expect(pool.has('C')).toBe(false);
  ports.requestAcquisition(contender, pool);
  expect(calls).toEqual(['synchronize:C', 'request:C']);
  expect(pool.has('C')).toBe(true);
  expect(
    mounted
      .filter((pane) => pool.has(pane.props.uid))
      .map((pane) => pane.props.uid)
      .toSorted()
  ).toEqual(['B', 'C']);
});

test('a stale owner selection leaves all panes untouched until capture is rebound', () => {
  const {mounted, pool} = environment();
  const calls: string[] = [];
  const ports = recencyPorts(pool, calls);
  const retry = passiveRetry();
  const participants = eligibleRecencyParticipants(mounted);
  if (!participants) throw new Error('Expected eligible owners before stale capture check');
  expect(
    performRecencyChallenge(mounted, {
      participants,
      instrumentation: {uid: 'A', ports},
      passiveRetry: retry
    })
  ).toBeUndefined();
  expect(calls).toEqual([]);
  expect(forceRecencyChallenge(mounted, {instrumentation: {uid: 'A', ports}, passiveRetry: retry})).toBeUndefined();
  expect(calls).toEqual([]);
  const result = forceRecencyChallenge(mounted, {instrumentation: {uid: 'B', ports}, passiveRetry: retry});
  if (!result) throw new Error('Fresh owner was not challenged');
  verifyRecency(result);
});

test('a missing pool after owner synchronization fails without another command', () => {
  const {mounted, pool} = environment();
  const calls: string[] = [];
  const ports = recencyPorts(pool, calls);
  const probe = () =>
    performRecencyChallenge(mounted, {
      participants: {older: 'A', newer: 'B', contender: 'C'},
      instrumentation: {
        uid: 'B',
        ports: {
          ...ports,
          synchronizeOwnerAndReadPool() {
            calls.push('capture');
            return null;
          }
        }
      },
      passiveRetry: passiveRetry()
    });
  expect(probe).toThrow('Pool capture failed');
  expect(calls).toEqual(['capture']);
});

test('the recency deadline uses its injected clock', async () => {
  let now = 100;
  let mountedDisposed = false;
  let patchDisposed = false;
  let retryDisposed = false;
  const mounted = {
    evaluate: async () => {},
    dispose: async () => {
      mountedDisposed = true;
    }
  };
  // SAFETY: This path uses only evaluateHandle to obtain these three fake handles.
  const page = {
    evaluateHandle: async (callback: unknown) => {
      if (callback === readMounted) return mounted;
      if (callback === createDescriptorPatcher) {
        return {
          dispose: async () => {
            patchDisposed = true;
          }
        };
      }
      return {
        dispose: async () => {
          retryDisposed = true;
        }
      };
    }
  } as Page;
  const waited: number[] = [];
  const wait: typeof waitForCondition = async (_condition, timeout) => {
    waited.push(timeout);
    now += timeout;
  };

  await expect(runRecencyChallenge(page, 50, wait, () => now)).rejects.toThrow(
    'No current recency owners remained before the challenge command'
  );

  expect(waited).toEqual([50]);
  expect(now).toBe(150);
  expect(mountedDisposed).toBe(true);
  expect(patchDisposed).toBe(true);
  expect(retryDisposed).toBe(true);
});
