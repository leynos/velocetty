/**
 * @file Check pane ownership, selection retention and pool state at each checkpoint.
 * context-pool.ts records each new pane once and reuses that expectation through all transitions.
 */
import assert from 'node:assert/strict';
import type {SelectionTarget} from './pool-mounted';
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
  select: (target: SelectionTarget) => Promise<string>;
}>;

/** For example, wait for the new pane's first fit without reselecting any existing owner. */
export async function selectNewPane(panes: PaneState[], expected: Map<string, ExpectedPane>, ports: InitialSelection) {
  const added = panes.filter((pane) => !expected.has(pane.uid));
  assert.equal(added.length, 1, 'Expected one new pane UID');
  const owner = expectedPane(added[0]);
  if ([...expected.values()].some((old) => old.selection === owner.selection)) throw new Error('Reused PTY owner');
  expected.set(owner.uid, owner);
  await ports.settle(owner.uid);
  assert.equal(
    await ports.select({uid: owner.uid, length: owner.selection.length}),
    owner.selection,
    'Initial selection did not match the PTY owner'
  );
}

/** Example: a swapped record stream must fail even when its local numbering is correct. */
export function verifyPane(pane: PaneState, expected: ExpectedPane) {
  if (pane.uid !== expected.uid) throw new Error('Changed pane UID');
  if (pane.records.length !== expected.records.length || pane.records.some((line, i) => line !== expected.records[i]))
    throw new Error(`Missing or changed PTY record in ${pane.uid}`);
  if (pane.selection !== expected.selection) throw new Error(`Lost selection in ${pane.uid}`);
}

/** For example, three visible panes can still have the old height after the tab closes. */
export function allPanesFitted(states: PaneState[], owners: readonly string[]) {
  if (states.length !== owners.length || owners.length === 0) return false;
  const byUid = new Map(states.map((pane) => [pane.uid, pane]));
  return owners.every((uid) => {
    const pane = byUid.get(uid);
    if (!pane?.visible || !pane.proposed) return false;
    return pane.columns === pane.proposed.cols && pane.rows === pane.proposed.rows;
  });
}

type TabClosePorts = {
  settle: () => Promise<void>;
  record: (name: 'tab-closed') => Promise<PaneState[]>;
};

/** For example, --coalesced-close skips only the fit barrier, keeping the same checkpoint assertions. */
export async function observeTabClose(owners: string[], coalesced: boolean, ports: TabClosePorts) {
  if (!coalesced) await ports.settle();
  const state = await ports.record('tab-closed');
  verifySurvivors(state, owners);
  if (!coalesced) assert.ok(allPanesFitted(state, owners), 'Tab-close geometry changed before capture');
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
  if (policy.actual !== 'webgl') return;
  const visible = states.filter((pane) => pane.visible).length;
  // Loss is simulated at capacity. Only the targeted owner may relinquish its slot.
  const lost = checkpoint === 'context-lost';
  if (lost) assert.equal(visible, policy.cap, 'Context loss requires visible owners at capacity');
  assert.equal(slots, lost ? policy.cap - 1 : Math.min(visible, policy.cap), 'WebGL occupancy');
}

/** At cap two, lose the active second split before a waiting third split can take its slot. */
export function recoveryTarget(states: readonly PaneState[], cap: number): PaneState {
  assert.equal(states.length, cap, 'Recovery needs exactly one pane per slot');
  const target = states.find((pane) => pane.active && pane.visible && pane.backend === 'webgl' && pane.hasContext);
  assert.ok(target, 'No active WebGL context available for loss simulation');
  return target;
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
  const event = recovered.acquisition;
  assert.ok(event, 'Missing acquisition transition');
  assert.equal(event.uid, lost.uid, 'Wrong acquisition owner');
  assert.equal(event.failedAt, lost.lastFailureAt, 'Different failure timestamp');
  assert.ok(event.acquiredAt - event.failedAt >= lost.cooldownMs, 'Premature reacquisition');
  assert.ok(event.acquiredAt <= recovered.observedAt, 'Acquisition after recovery sample');
}

/** For example, reject an unrecognized UID even when occupancy is correct. */
export function verifyCheckpoint(
  {name, panes, closed = []}: {name: string; panes: PaneState[]; closed?: readonly string[]},
  policy: Policy,
  expected: ReadonlyMap<string, ExpectedPane>
) {
  verifyPool(panes, policy, name);
  for (const pane of panes) {
    const owner = expected.get(pane.uid);
    if (!owner) throw new Error('Unknown pane UID');
    verifyPane(pane, owner);
  }
  // Preserve the full history for the report, including previously closed panes.
  for (const uid of closed) verifyClosedPane(panes, uid);
  verifySurvivors(
    panes,
    [...expected.keys()].filter((uid) => !closed.includes(uid))
  );
}

/** For example, the three splits covered by the new tab must all be hidden and in fallback. */
export function verifyCoveredPanes(hidden: PaneState[]) {
  if (hidden.slice(0, 3).some((pane) => pane.visible || pane.backend === 'webgl'))
    throw new Error('Covered pane retained a slot');
}

/** For example, closing the active split removes its UID even if the remaining slot count is correct. */
export function verifyClosedPane(closed: PaneState[], closing: string) {
  assert.ok(!closed.some((pane) => pane.uid === closing), 'Closed pane retained its slot');
}

function verifySurvivors(state: PaneState[], owners: string[]) {
  assert.deepEqual(state.map((pane) => pane.uid).toSorted(), owners.toSorted(), 'Unexpected surviving pane UIDs');
}

type PendingClosePorts = {
  settle: (owners: string[]) => Promise<void>;
  record: (name: 'pending-retry-closed') => Promise<PaneState[]>;
};

/** For example, check both split neighbours after closing the third while its retry is pending. */
export async function observePendingRetryClose(before: PaneState[], closing: string, ports: PendingClosePorts) {
  const owners = before.flatMap(({uid}) => (uid === closing ? [] : [uid]));
  assert.equal(owners.length, 2, 'Expected two surviving splits after pending retry closure');
  await ports.settle(owners);
  const state = await ports.record('pending-retry-closed');
  verifyClosedPane(state, closing);
  verifySurvivors(state, owners);
  assert.ok(allPanesFitted(state, owners), 'Pending retry closure geometry changed before capture');
}
