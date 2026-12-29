/**
 * @file Check pane ownership, selection retention and pool state at each checkpoint.
 * context-pool.ts records each new pane once and reuses that expectation through all transitions.
 */
import assert from 'node:assert/strict';
import type {PaneState} from './pool-probe';

export type ExpectedPane = Readonly<{uid: string; records: string[]; selection: string}>;

/** Example: P42-1 pins the pane's selection and terminal sentinel P42-3. */
export function expectedPane(pane: PaneState): ExpectedPane {
  const match = /^P(\d+)-1$/.exec(pane.records[0]);
  if (!match) throw new Error('Malformed first PTY record');
  const records = [1, 2, 3].map((n) => `P${match[1]}-${n}`);
  return {uid: pane.uid, records, selection: records[0]};
}

type InitialSelection = Readonly<{
  settle: (uid: string) => Promise<void>;
  select: (uid: string) => Promise<string>;
}>;

/** For example, wait for the new pane's first fit without reselecting any existing owner. */
export async function selectNewPane(panes: PaneState[], expected: Map<string, ExpectedPane>, ports: InitialSelection) {
  const added = panes.filter((pane) => !expected.has(pane.uid));
  assert.equal(added.length, 1, 'Expected one new pane UID');
  const owner = expectedPane(added[0]);
  if ([...expected.values()].some((old) => old.selection === owner.selection)) throw new Error('Reused PTY owner');
  expected.set(owner.uid, owner);
  await ports.settle(owner.uid);
  assert.equal(await ports.select(owner.uid), owner.selection, 'Initial selection did not match the PTY owner');
}

/** Example: a swapped record stream must fail even when its local numbering is correct. */
export function verifyPane(pane: PaneState, expected: ExpectedPane) {
  if (pane.uid !== expected.uid) throw new Error('Changed pane UID');
  if (pane.records.length !== expected.records.length || pane.records.some((line, i) => line !== expected.records[i]))
    throw new Error(`Missing or changed PTY record in ${pane.uid}`);
  if (pane.selection !== expected.selection) throw new Error(`Lost selection in ${pane.uid}`);
}

type Policy = Readonly<{cap: number; actual: string; fallback: string}>;

function verifyBackend(pane: PaneState, policy: Policy) {
  assert.equal(pane.cap, policy.cap, 'Unexpected mounted context cap');
  if (pane.backend !== 'webgl') {
    assert.equal(pane.backend, policy.fallback, 'Unexpected fallback backend');
    assert.ok(!pane.hasContext, 'Fallback retained a live context');
    return;
  }
  assert.equal(policy.actual, 'webgl', 'Unexpected WebGL renderer in fallback run');
  assert.ok(pane.visible && pane.hasContext, 'Unexpected WebGL ownership');
}

/** Example: reject stale slots after a tab change and require both slots after reopening. */
export function verifyPool(states: PaneState[], policy: Policy, checkpoint: string) {
  for (const pane of states) verifyBackend(pane, policy);
  const slots = states.filter((pane) => pane.backend === 'webgl').length;
  if (slots > policy.cap) throw new Error('WebGL cap exceeded');
  if (policy.actual === 'webgl' && checkpoint !== 'context-lost') {
    const visible = states.filter((pane) => pane.visible).length;
    assert.equal(slots, Math.min(visible, policy.cap), 'WebGL occupancy');
  }
}

/** Example: a simulated loss must enter fallback and schedule a 500 ms retry. */
export function verifyCooldown(target: PaneState | undefined, fallback: string): asserts target is PaneState {
  assert.ok(target, 'Lost pane disappeared');
  assert.equal(target.backend, fallback, 'Context did not detach');
  assert.equal(target.failureCount, 1, 'Unexpected failure count');
  assert.equal(target.cooldownMs, 500, 'Unexpected cooldown');
  assert.ok(target.lastFailureAt > 0 && target.retryPending, 'Missing failure timestamp or retry');
}

/** Example: the third split must evict the oldest UID even if DOM order changes. */
export function verifyPressure(states: PaneState[], policy: Policy, oldest: string | undefined) {
  assert.ok(
    states.every((pane) => pane.visible),
    'Split pane hidden'
  );
  if (policy.actual !== 'webgl' || states.length <= policy.cap) return;
  const evicted = states.find((pane) => pane.uid === oldest);
  assert.equal(evicted?.backend, policy.fallback, 'Least recently visible pane did not fall back');
}

/** Example: reacquisition must clear the failure state and respect the cooldown. */
export function verifyReacquisition(lost: PaneState, recovered: PaneState | undefined) {
  assert.ok(recovered, 'Lost pane disappeared');
  assert.equal(recovered.uid, lost.uid, 'Different pane reacquired');
  assert.equal(recovered.backend, 'webgl', 'WebGL did not recover');
  assert.equal(recovered.failureCount, 0, 'Failure count was not reset');
  assert.equal(recovered.retryPending, false, 'Unexpected pending retry');
  assert.ok(recovered.observedAt - lost.lastFailureAt >= lost.cooldownMs, 'Premature reacquisition');
}
