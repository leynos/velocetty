/** @file Check generated retry, recency and cleanup transitions against the live pool. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {environment} from '../testUtils/pool-environment';
import {applyPressure, prepareRecency, verifyRecency} from '../replay/pool-recency';
import {inspectReleased, retainClosing, verifyPendingClose} from '../replay/pool-cleanup';
import {removedDuringUnmount, watchUnmount} from '../replay/pool-retry';
import type {Mounted, Pool} from '../replay/pool-mounted';

const propertyOptions = {numRuns: fastCheckRunCount(), seed: 349_401};

type Intent = 'retry' | 'request';
type PoolOperation = Intent | 'release-A' | 'release-B';
type Snapshot = {members: string[]; attached: string[]};
type IntentAttempt = {intent: Intent; before: Snapshot; after: Snapshot};
type IntentProbe = {calls: Intent[]; observe: (intent: Intent) => IntentAttempt};

function snapshot(mounted: Mounted[], has: (uid: string) => boolean): Snapshot {
  return {
    members: mounted.flatMap((pane) => (has(pane.props.uid) ? [pane.props.uid] : [])).toSorted(),
    attached: mounted.flatMap((pane) => (pane.webglAddon ? [pane.props.uid] : [])).toSorted()
  };
}

function blocksFullPassiveRetry(intent: Intent, before: Snapshot, capacity: number) {
  if (intent !== 'retry') return false;
  if (before.members.length !== capacity) return false;
  return !before.members.includes('C');
}

function createIntentProbe(
  mounted: Mounted[],
  pool: ReturnType<typeof environment>['pool'],
  contender: Mounted
): IntentProbe {
  const calls: Intent[] = [];
  const observed: IntentAttempt[] = [];
  const ensure = contender.ensureWebGLRenderer;
  contender.ensureWebGLRenderer = (slots, intent = 'request') => {
    calls.push(intent);
    const before = snapshot(mounted, (uid) => pool.has(uid));
    if (blocksFullPassiveRetry(intent, before, pool.maxContexts)) return;
    ensure.call(contender, slots);
  };

  let currentIntent: Intent = 'retry';
  contender.syncRendererForVisibility = function () {
    this.ensureWebGLRenderer(pool, currentIntent);
  };
  const receiver = new Proxy(contender, {
    get(target, key: keyof Mounted) {
      if (key === 'ensureWebGLRenderer') {
        return (slots: Pool, intent: Intent) => {
          const before = snapshot(mounted, (uid) => pool.has(uid));
          target.ensureWebGLRenderer(slots, intent);
          observed.push({intent, before, after: snapshot(mounted, (uid) => pool.has(uid))});
        };
      }
      return target[key];
    }
  });

  function observe(intent: Intent): IntentAttempt {
    currentIntent = intent;
    contender.syncRendererForVisibility.call(receiver);
    const attempt = observed.at(-1);
    if (!attempt) throw new Error('Receiver did not observe the visibility call');
    return attempt;
  }

  return {calls, observe};
}

function isReleaseOperation(operation: PoolOperation): operation is 'release-A' | 'release-B' {
  return operation === 'release-A' || operation === 'release-B';
}

function releaseOwner(operation: 'release-A' | 'release-B', mounted: Mounted[]) {
  const uid = operation === 'release-A' ? 'A' : 'B';
  mounted.find((pane) => pane.props.uid === uid)?.detachWebGLRenderer();
}

function assertIntentAttempt(intent: Intent, attempt: IntentAttempt, capacity: number) {
  expect(attempt.intent).toBe(intent);
  if (blocksFullPassiveRetry(intent, attempt.before, capacity)) {
    expect(attempt.after).toEqual(attempt.before);
  }
  if (intent === 'request') expect(attempt.after.members).toContain('C');
}

function applyPoolOperation(
  operation: PoolOperation,
  mounted: Mounted[],
  pool: ReturnType<typeof environment>['pool'],
  probe: IntentProbe
) {
  if (isReleaseOperation(operation)) {
    releaseOwner(operation, mounted);
  } else {
    assertIntentAttempt(operation, probe.observe(operation), pool.maxContexts);
  }
  const current = snapshot(mounted, (uid) => pool.has(uid));
  expect(current.members).toEqual(current.attached);
  expect(current.members.length).toBeLessThanOrEqual(pool.maxContexts);
}

function verifyIntentHistory(operations: PoolOperation[]) {
  const {mounted, pool, contender} = environment();
  const probe = createIntentProbe(mounted, pool, contender);
  for (const operation of operations) applyPoolOperation(operation, mounted, pool, probe);
  expect(probe.calls).toEqual(operations.filter((operation): operation is Intent => !isReleaseOperation(operation)));
}

function mountInGeneratedOrder(uids: string[], available: Mounted[]) {
  const mounted = uids.flatMap((uid) => {
    const pane = available.find((candidate) => candidate.props.uid === uid);
    return pane ? [pane] : [];
  });
  if (mounted.length !== uids.length) throw new Error('Generated an unknown pane');
  return mounted;
}

function requiredPane(mounted: Mounted[], uid: string) {
  const pane = mounted.find((candidate) => candidate.props.uid === uid);
  if (!pane) throw new Error(`Generated no pane ${uid}`);
  return pane;
}

function installPassiveRetry(contender: Mounted, pool: ReturnType<typeof environment>['pool']) {
  const calls: Intent[] = [];
  const attach = contender.ensureWebGLRenderer;
  contender.ensureWebGLRenderer = (slots, intent = 'request') => {
    calls.push(intent);
    if (intent === 'request') attach.call(contender, slots);
  };
  contender.syncRendererForVisibility = function () {
    this.ensureWebGLRenderer(pool, 'retry');
  };
  return calls;
}

function requirePressureResult(mounted: Mounted[]) {
  const result = applyPressure(prepareRecency(mounted));
  if (!result) throw new Error('Missing eligible retry');
  return result;
}

test('ordinary requests surrounding a passive retry cannot hide the retry observation', () => {
  const {mounted, pool} = environment();
  const contender = requiredPane(mounted, 'C');
  const calls = installPassiveRetry(contender, pool);
  contender.syncRendererForVisibility = function () {
    this.ensureWebGLRenderer(pool, 'request');
    this.ensureWebGLRenderer(pool, 'retry');
    this.ensureWebGLRenderer(pool, 'request');
  };
  const result = requirePressureResult(mounted);
  verifyRecency(result);
  expect(result.passive).toEqual({attached: false, member: false});
  expect(calls).toEqual(['retry', 'request']);
});

function verifyRecencyOrder(uids: string[]) {
  const {mounted: original, pool} = environment();
  const mounted = mountInGeneratedOrder(uids, original);
  const contender = requiredPane(mounted, 'C');
  const calls = installPassiveRetry(contender, pool);
  const result = requirePressureResult(mounted);
  verifyRecency(result);
  expect(result.passive).toEqual({attached: false, member: false});
  expect(result.members).toContain(result.refreshed);
  expect(result.members).toContain(result.contender);
  expect(result.members).not.toContain(result.newest);
  expect(calls).toEqual(['retry', 'request']);
}

type RetryStep = {kind: 'context-loss'} | {kind: 'cooldown-expiry'; elapsed: number} | {kind: 'retry'};
type TimerEvent = {name: string; pid: number; tid: number; args?: {data: {timerId: number}}};
type RetryHistory = {
  uid: string;
  mounted: Mounted[];
  pool: ReturnType<typeof environment>['pool'];
  pane: Mounted;
  survivor: Mounted;
  now: number;
  nextTimer: number;
  activeTimers: Set<number>;
  trace: TimerEvent[];
};

const retryStep: fc.Arbitrary<RetryStep> = fc.oneof(
  fc.constant({kind: 'context-loss'} as const),
  fc.integer({min: 0, max: 1000}).map((elapsed) => ({kind: 'cooldown-expiry', elapsed}) as const),
  fc.constant({kind: 'retry'} as const)
);

function createRetryHistory(uid: string): RetryHistory {
  const {mounted, pool} = environment();
  const pane = mounted.find((candidate) => candidate.props.uid === uid);
  const survivor = mounted.find((candidate) => candidate.props.uid !== uid && pool.has(candidate.props.uid));
  if (!pane || !survivor) throw new Error('Generated a missing owner');
  const state: RetryHistory = {
    uid,
    mounted,
    pool,
    pane,
    survivor,
    now: 1000,
    nextTimer: 0,
    activeTimers: new Set(),
    trace: []
  };
  pane.webglCooldownMs = 500;
  installRetryCallbacks(state);
  return state;
}

function installRetryCallbacks(state: RetryHistory) {
  state.pane.retryWebGLRenderer = function (slots) {
    const timer = this.webglRetryTimer;
    if (timer === null) return;
    if (state.now < this.webglLastFailureAt + this.webglCooldownMs) return;
    state.activeTimers.delete(timer);
    this.webglRetryTimer = null;
    this.ensureWebGLRenderer(slots);
    this.webglFailureCount = 0;
  };
  state.pane.componentWillUnmount = function () {
    const timer = this.webglRetryTimer;
    state.trace.push({name: 'pool-unmount-start', pid: 7, tid: 11});
    if (timer !== null) {
      state.activeTimers.delete(timer);
      state.trace.push({name: 'TimerRemove', pid: 7, tid: 11, args: {data: {timerId: timer}}});
    }
    this.webglRetryTimer = null;
    this.detachWebGLRenderer();
    state.trace.push({name: 'pool-unmount-end', pid: 7, tid: 11});
  };
}

function loseContext(state: RetryHistory) {
  state.pane.detachWebGLRenderer();
  state.pane.webglFailureCount += 1;
  state.pane.webglLastFailureAt = state.now;
  if (state.pane.webglRetryTimer !== null) state.activeTimers.delete(state.pane.webglRetryTimer);
  state.nextTimer += 1;
  state.pane.webglRetryTimer = state.nextTimer;
  state.activeTimers.add(state.nextTimer);
}

function checkLiveRetryState(state: RetryHistory) {
  expect(state.pool.has(state.uid)).toBe(Boolean(state.pane.webglAddon));
  expect(state.pool.has(state.survivor.props.uid)).toBe(true);
  expect(state.survivor.webglAddon).not.toBeNull();
  expect(state.pool.size).toBeLessThanOrEqual(state.pool.maxContexts);
  expect(state.activeTimers.size).toBe(state.pane.webglRetryTimer === null ? 0 : 1);
}

function applyRetryStep(state: RetryHistory, step: RetryStep) {
  switch (step.kind) {
    case 'context-loss': {
      loseContext(state);
      break;
    }
    case 'cooldown-expiry': {
      state.now += step.elapsed;
      break;
    }
    case 'retry': {
      retryPane(state.pane, state.pool);
      break;
    }
  }
  checkLiveRetryState(state);
}

function retryPane(pane: Mounted, pool: Pool) {
  const retry = pane.retryWebGLRenderer;
  if (!retry) throw new Error('Generated pane has no retry operation');
  retry.call(pane, pool);
}

function verifyClosedRetryHistory(state: RetryHistory, postUnmountRetries: number) {
  const retained = retainClosing(state.mounted, {uid: state.uid, pools: [state.pool]});
  const watcher = watchUnmount(retained);
  const timer = state.pane.webglRetryTimer;
  try {
    state.pane.componentWillUnmount();
    const cancellation = {
      pendingAtUnmount: watcher.evidence.pendingAtUnmount,
      cancelledAtUnmount: timer !== null && removedDuringUnmount(state.trace, timer)
    };
    verifyPendingClose({...inspectReleased(retained), cancellation});
  } finally {
    watcher.stop();
  }

  expect(state.activeTimers.size).toBe(0);
  expect(state.pool.has(state.uid)).toBe(false);
  expect(state.pool.has(state.survivor.props.uid)).toBe(true);
  expect(state.survivor.webglAddon).not.toBeNull();
  for (let attempt = 0; attempt < postUnmountRetries; attempt += 1) retryPane(state.pane, state.pool);
  expect(state.pool.has(state.uid)).toBe(false);
  expect(state.activeTimers.size).toBe(0);
}

test('retry and request histories preserve ownership across changing pool occupancy', () => {
  const operation = fc.constantFrom<PoolOperation>('retry', 'request', 'release-A', 'release-B');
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
      (uid, steps, postUnmountRetries) => {
        const state = createRetryHistory(uid);
        for (const step of steps) applyRetryStep(state, step);
        loseContext(state);
        checkLiveRetryState(state);
        verifyClosedRetryHistory(state, postUnmountRetries);
      }
    ),
    {...propertyOptions, seed: 349_403}
  );
});
