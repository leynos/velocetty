/**
 * @file Verify generated WebGL pool policies against mounted test doubles.
 *
 * These properties drive `pool-recency.ts` through the shared real-pool fixture,
 * and verify cleanup and retry evidence through `pool-cleanup.ts` and
 * `pool-retry.ts`. The seeded operation histories cover capacity, LRU pressure,
 * cooldown retries, and unmount cleanup without launching Electron.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {environment} from '../testUtils/pool-environment';
import {forceRecencyChallenge, verifyRecency} from '../replay/pool-recency';
import {inspectReleased, retainClosing, verifyPendingClose} from '../replay/pool-cleanup';
import {removedDuringUnmount, watchUnmount} from '../replay/pool-retry';
import type {Mounted} from '../replay/pool-mounted';
import type {RendererRequestPorts} from '../replay/pool-instrumentation';
import {installPassiveRetry} from '../replay/pool-passive-retry';
import {createDescriptorPatcher} from '../replay/pool-descriptor-patch';

const patchPort = () => ({patch: createDescriptorPatcher()});

const propertyOptions = {numRuns: fastCheckRunCount(), seed: 349_401};
type Operation = 'retry' | 'request' | 'release-A' | 'release-B';
type Snapshot = {members: string[]; attached: string[]};
type RetryPorts = RendererRequestPorts & {
  triggerRetry: (owner: Mounted) => ReturnType<RendererRequestPorts['synchronizeOwnerAndReadPool']>;
};

function snapshot(mounted: Mounted[], has: (uid: string) => boolean): Snapshot {
  return {
    members: mounted.flatMap((pane) => (has(pane.props.uid) ? [pane.props.uid] : [])).toSorted(),
    attached: mounted.flatMap((pane) => (pane.webglAddon ? [pane.props.uid] : [])).toSorted()
  };
}

function requestPorts(pool: ReturnType<typeof environment>['pool'], calls: string[]): RetryPorts {
  return {
    synchronizeOwnerAndReadPool(owner) {
      calls.push(`synchronize:${owner.props.uid}`);
      owner.syncRendererForVisibility();
      return pool;
    },
    triggerRetry(owner) {
      calls.push(`retry:${owner.props.uid}`);
      if (!owner.webglAddon && pool.size < pool.maxContexts) owner.ensureWebGLRenderer(pool, 'retry');
      return pool;
    },
    requestAcquisition(owner, slots) {
      calls.push(`request:${owner.props.uid}`);
      owner.ensureWebGLRenderer(slots, 'request');
    },
    detach(owner) {
      calls.push(`detach:${owner.props.uid}`);
      owner.detachWebGLRenderer();
    },
    synchronize(owner) {
      calls.push(`synchronize:${owner.props.uid}`);
      owner.syncRendererForVisibility();
    }
  };
}

function assertPoolMatchesAttachments(mounted: Mounted[], pool: ReturnType<typeof environment>['pool']) {
  const state = snapshot(mounted, (uid) => pool.has(uid));
  expect(state.members).toEqual(state.attached);
  expect(state.members.length).toBeLessThanOrEqual(pool.maxContexts);
  return state;
}

type ApplyRetryInput = {
  contender: Mounted;
  mounted: Mounted[];
  before: Snapshot;
  pool: ReturnType<typeof environment>['pool'];
  ports: RetryPorts;
};

function applyRetry({contender, mounted, before, pool, ports}: ApplyRetryInput) {
  ports.triggerRetry(contender);
  if (before.members.length === pool.maxContexts && !before.members.includes('C')) {
    expect(assertPoolMatchesAttachments(mounted, pool)).toEqual(before);
  }
}

function applyRequest(contender: Mounted, pool: ReturnType<typeof environment>['pool'], ports: RendererRequestPorts) {
  ports.requestAcquisition(contender, pool);
  expect(pool.has('C')).toBe(true);
}

function applyRelease(
  operation: Extract<Operation, 'release-A' | 'release-B'>,
  mounted: Mounted[],
  ports: RendererRequestPorts
) {
  const uid = operation === 'release-A' ? 'A' : 'B';
  const owner = mounted.find((pane) => pane.props.uid === uid);
  if (!owner) throw new Error('Missing releasable owner');
  ports.detach(owner);
}

function applyGeneratedOperation(
  operation: Operation,
  mounted: Mounted[],
  pool: ReturnType<typeof environment>['pool'],
  ports: RetryPorts
) {
  const contender = mounted.find((pane) => pane.props.uid === 'C');
  if (!contender) throw new Error('Missing retry candidate');
  const before = assertPoolMatchesAttachments(mounted, pool);
  switch (operation) {
    case 'retry': {
      applyRetry({contender, mounted, before, pool, ports});
      break;
    }
    case 'request': {
      applyRequest(contender, pool, ports);
      break;
    }
    case 'release-A':
    case 'release-B': {
      applyRelease(operation, mounted, ports);
      break;
    }
  }
  assertPoolMatchesAttachments(mounted, pool);
}

function verifyIntentHistory(operations: Operation[]) {
  const {mounted, pool} = environment();
  const calls: string[] = [];
  const ports = requestPorts(pool, calls);
  for (const operation of operations) applyGeneratedOperation(operation, mounted, pool, ports);
  const expectedCalls = operations.flatMap((operation) =>
    operation === 'release-A' || operation === 'release-B' ? [`detach:${operation.slice(-1)}`] : [`${operation}:C`]
  );
  expect(calls).toEqual(expectedCalls);
}

function verifyRecencyOrder(uids: string[]) {
  const {mounted: original, pool} = environment();
  const mounted = uids.flatMap((uid) => {
    const pane = original.find((candidate) => candidate.props.uid === uid);
    return pane ? [pane] : [];
  });
  if (mounted.length !== uids.length) throw new Error('Generated an unknown pane');
  const calls: string[] = [];
  const result = forceRecencyChallenge(mounted, {
    instrumentation: {uid: mounted.filter((pane) => pane.webglAddon)[1].props.uid, ports: requestPorts(pool, calls)},
    passiveRetry: installPassiveRetry(patchPort())
  });
  if (!result) throw new Error('Missing eligible retry');
  verifyRecency(result);
  expect(result.members).toContain(result.refreshed);
  expect(result.members).toContain(result.contender);
  expect(result.members).not.toContain(result.newest);
  expect(calls).toEqual([
    `synchronize:${result.newest}`,
    `detach:${result.newest}`,
    `request:${result.newest}`,
    `synchronize:${result.refreshed}`,
    `request:${result.contender}`
  ]);
}

type RetryStep = {kind: 'context-loss'} | {kind: 'cooldown-expiry'; elapsed: number} | {kind: 'retry'};

type RetryTraceEvent = {name: string; pid: number; tid: number; args?: {data: {timerId: number}}};
type RetryHistoryFixture = {
  mounted: Mounted[];
  pool: ReturnType<typeof environment>['pool'];
  pane: Mounted;
  survivor: Mounted;
  ports: RetryPorts;
  activeTimers: Set<number>;
  trace: RetryTraceEvent[];
  loseContext: () => void;
  advanceCooldown: (elapsed: number) => void;
  checkLiveState: () => void;
};

const retryStep: fc.Arbitrary<RetryStep> = fc.oneof(
  fc.constant({kind: 'context-loss'} as const),
  fc.integer({min: 0, max: 1000}).map((elapsed) => ({kind: 'cooldown-expiry', elapsed}) as const),
  fc.constant({kind: 'retry'} as const)
);

function retryHistoryFixture(uid: string): RetryHistoryFixture {
  const {mounted, pool} = environment();
  const paneCandidate = mounted.find((candidate) => candidate.props.uid === uid);
  const survivor = mounted.find((candidate) => candidate.props.uid !== uid && pool.has(candidate.props.uid));
  if (!paneCandidate || !survivor) throw new Error('Generated a missing owner');
  const pane: Mounted = paneCandidate;

  let now = 1000;
  let nextTimer = 0;
  const activeTimers = new Set<number>();
  const trace: RetryTraceEvent[] = [];
  pane.webglCooldownMs = 500;
  const ports: RetryPorts = {
    synchronizeOwnerAndReadPool(owner) {
      owner.syncRendererForVisibility();
      return pool;
    },
    triggerRetry(owner) {
      const timer = owner.webglRetryTimer;
      if (timer === null || now < owner.webglLastFailureAt + owner.webglCooldownMs) return null;
      activeTimers.delete(timer);
      owner.webglRetryTimer = null;
      owner.ensureWebGLRenderer(pool, 'retry');
      owner.webglFailureCount = 0;
      return pool;
    },
    requestAcquisition(owner, slots) {
      owner.ensureWebGLRenderer(slots, 'request');
    },
    detach: (owner) => owner.detachWebGLRenderer(),
    synchronize: (owner) => owner.syncRendererForVisibility()
  };
  pane.componentWillUnmount = function () {
    const timer = this.webglRetryTimer;
    trace.push({name: 'pool-unmount-start', pid: 7, tid: 11});
    if (timer !== null) {
      activeTimers.delete(timer);
      trace.push({name: 'TimerRemove', pid: 7, tid: 11, args: {data: {timerId: timer}}});
    }
    this.webglRetryTimer = null;
    this.detachWebGLRenderer();
    trace.push({name: 'pool-unmount-end', pid: 7, tid: 11});
  };

  function loseContext() {
    ports.detach(pane);
    pane.webglFailureCount += 1;
    pane.webglLastFailureAt = now;
    if (pane.webglRetryTimer !== null) activeTimers.delete(pane.webglRetryTimer);
    nextTimer += 1;
    pane.webglRetryTimer = nextTimer;
    activeTimers.add(nextTimer);
  }

  return {
    mounted,
    pool,
    pane,
    survivor,
    ports,
    activeTimers,
    trace,
    loseContext,
    advanceCooldown: (elapsed: number) => {
      now += elapsed;
    },
    checkLiveState: () => {
      expect(pool.has(uid)).toBe(Boolean(pane.webglAddon));
      expect(pool.has(survivor.props.uid)).toBe(true);
      expect(survivor.webglAddon).not.toBeNull();
      expect(pool.size).toBeLessThanOrEqual(pool.maxContexts);
      expect(activeTimers.size).toBe(pane.webglRetryTimer === null ? 0 : 1);
    }
  };
}

function verifyRetryClose(fixture: RetryHistoryFixture, postUnmountRetries: number) {
  const {mounted, pool, pane, survivor, ports, activeTimers, trace, loseContext} = fixture;
  loseContext();
  const retained = retainClosing(mounted, {uid: pane.props.uid, pools: [pool]});
  const watcher = watchUnmount(pane, patchPort());
  try {
    pane.componentWillUnmount();
    const timer = watcher.evidence.timer;
    const cancellation = {
      pendingAtUnmount: watcher.evidence.pendingAtUnmount,
      cancelledAtUnmount: removedDuringUnmount(trace, timer)
    };
    verifyPendingClose({...inspectReleased(retained), cancellation});
    expect(activeTimers.size).toBe(0);
    expect(pool.has(pane.props.uid)).toBe(false);
    expect(pool.has(survivor.props.uid)).toBe(true);
    expect(survivor.webglAddon).not.toBeNull();
    for (let attempt = 0; attempt < postUnmountRetries; attempt += 1) ports.triggerRetry(pane);
    expect(pool.has(pane.props.uid)).toBe(false);
    expect(activeTimers.size).toBe(0);
  } finally {
    watcher.stop();
  }
}

function verifyRetryHistory(uid: string, steps: RetryStep[], postUnmountRetries: number) {
  const fixture = retryHistoryFixture(uid);
  for (const step of steps) {
    if (step.kind === 'context-loss') fixture.loseContext();
    if (step.kind === 'cooldown-expiry') fixture.advanceCooldown(step.elapsed);
    if (step.kind === 'retry') fixture.ports.triggerRetry(fixture.pane);
    fixture.checkLiveState();
  }
  verifyRetryClose(fixture, postUnmountRetries);
}

test('retry and request histories preserve ownership across changing pool occupancy', () => {
  const operation = fc.constantFrom<Operation>('retry', 'request', 'release-A', 'release-B');
  fc.assert(fc.property(fc.array(operation, {minLength: 1, maxLength: 30}), verifyIntentHistory), propertyOptions);
});

test('recency pressure evicts the released owner across generated mounted orders', () => {
  const order = fc.shuffledSubarray(['A', 'B', 'C'], {minLength: 3, maxLength: 3});
  fc.assert(fc.property(order, verifyRecencyOrder), {...propertyOptions, seed: 349_402});
});

test('retry histories cancel pending work at unmount and retain survivor ownership', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('A', 'B'),
      fc.array(retryStep, {maxLength: 30}),
      fc.integer({min: 1, max: 8}),
      verifyRetryHistory
    ),
    {...propertyOptions, seed: 349_403}
  );
});
