/** @file Exercise recency, eligibility and stale ownership with injected renderer ports. */
import {expect, test} from 'bun:test';
import {environment} from '../testUtils/pool-environment';
import {forceRecencyChallenge, verifyRecency} from '../replay/pool-recency';
import {installPoolCapture, type RendererRequestPorts} from '../replay/pool-instrumentation';
import {installPassiveRetry} from '../replay/pool-passive-retry';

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
      passiveRetry: installPassiveRetry()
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
  const instrumentation = installPoolCapture(mounted, 'B');
  const challenge = {instrumentation, passiveRetry: installPassiveRetry()};

  try {
    expect(forceRecencyChallenge(mounted, challenge)).toBeUndefined();
    expect(pool.has('C')).toBe(false);
    expect(syncCalls).toEqual([]);

    isEligible = true;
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
  const passiveRetry = installPassiveRetry();
  expect(forceRecencyChallenge(mounted, {instrumentation: {uid: 'A', ports}, passiveRetry})).toBeUndefined();
  expect(calls).toEqual([]);
  const result = forceRecencyChallenge(mounted, {instrumentation: {uid: 'B', ports}, passiveRetry});
  if (!result) throw new Error('Fresh owner was not challenged');
  verifyRecency(result);
});
