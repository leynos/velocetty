/**
 * @file Check the pool replay's expectations independently of Electron and real PTY timing.
 * The mounted probe applies these checks to every checkpoint in context-pool.ts.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {poolArgs, poolOptions, shellCommand} from '../replay/pool-options';
import {poolProfile} from '../replay/pool-profile';
import {
  allPanesFitted,
  expectedPane,
  observeTabClose,
  observePendingRetryClose,
  verifyCheckpoint,
  selectNewPane,
  verifyPane,
  verifyCoveredPanes,
  verifyClosedPane,
  recoveryTarget,
  verifyCooldown,
  verifyReacquisition,
  verifyPool,
  verifyPressure
} from '../replay/pool-checks';
import {selectMountedRecord} from '../replay/pool-commands';
import {readMountedRecords, type PaneState} from '../replay/pool-probe';

const command = ['results', 'packaged', 'hyper'];
const policy = {cap: 2, actual: 'webgl', fallback: 'canvas'};
function pane(pid: number, backend: PaneState['backend'] = 'webgl'): PaneState {
  return {
    uid: `uid-${pid}`,
    cap: 2,
    columns: 7,
    rows: 15,
    proposed: {cols: 7, rows: 15},
    active: false,
    visible: true,
    backend,
    hasContext: backend === 'webgl',
    records: [1, 2, 3].map((n) => `P${pid}-${n}`),
    selection: `P${pid}-1`,
    failureCount: 0,
    cooldownMs: 500,
    lastFailureAt: 0,
    observedAt: 1500,
    retryPending: false
  };
}

test('the configured cap, shell and fallback are pinned to the selected revision', () => {
  const old = poolOptions([...command, 'webgl', '5.3']);
  expect(old.fallback).toBe('canvas');
  expect(old.rounds).toBe(1);
  const profile = poolProfile(old);
  expect(profile.config.webGLRendererMaxContexts).toBe(2);
  expect(profile.config.shellArgs.at(-1)).toBe(shellCommand);
  expect(poolOptions([...command, 'webgl', '5.5', '--fallback=dom']).fallback).toBe('dom');
  expect(poolOptions([...command, 'webgl', '6.0', '--stress'])).toMatchObject({fallback: 'dom', rounds: 6});
  for (const flag of ['--cap=3', '--disable-gpu', '--fallback=unknown'])
    expect(() => poolOptions([...command, 'webgl', '5.3', flag])).toThrow();
});

test('GPU-disabled startup forces the real fallback path without SwiftShader', () => {
  const startup = poolOptions([...command, 'dom', '6.0', '--disable-gpu']);
  expect(poolProfile(startup).config.webGLRenderer).toBe(true);
  expect(poolProfile(poolOptions([...command, 'dom', '6.0'])).config.webGLRenderer).toBe(false);
  const original = ['--no-sandbox', '--use-angle=swiftshader', 'entry'];
  const flags = poolArgs(original, startup.disableGPU);
  expect(flags).toContain('--disable-webgl');
  expect(flags).toContain('--disable-gpu');
  expect(flags).not.toContain('--use-angle=swiftshader');
  expect(flags.at(-1)).toBe('entry');
  expect(poolArgs(original, false)).toEqual(original);
});

test('every owner retains its selection, ordered records and final sentinel', () => {
  fc.assert(
    fc.property(fc.integer({min: 1, max: 999_999}), (pid) => {
      const original = pane(pid);
      const expected = expectedPane(original);
      verifyPane(original, expected);
      const other = pane(pid + 1);
      expect(() => verifyPane({...original, records: other.records}, expected)).toThrow('PTY record');
      expect(() => verifyPane({...original, records: original.records.slice(0, 2)}, expected)).toThrow('PTY record');
      expect(() => verifyPane({...original, records: original.records.toReversed()}, expected)).toThrow('PTY record');
      expect(() => verifyPane({...original, selection: ''}, expected)).toThrow('selection');
      expect(() => verifyPane({...original, selection: other.selection}, expected)).toThrow('selection');
    }),
    {numRuns: fastCheckRunCount(), seed: 349}
  );
});

test('at capacity the oldest visible UID is evicted regardless of enumeration order', () => {
  const oldest = pane(1, 'canvas');
  const states = [pane(2), oldest, pane(3)];
  verifyPool(states, policy, 'over-cap');
  verifyPressure(states, policy, oldest.uid);
  expect(() => verifyPressure(states, policy, states[0].uid)).toThrow('Least recently visible');
  expect(() => verifyPool([pane(1), pane(2), pane(3)], policy, 'over-cap')).toThrow('cap exceeded');
  expect(() => verifyPool([{...oldest, cap: 3}], policy, 'at-cap')).toThrow('mounted context cap');
  expect(() => verifyPool([oldest, pane(3)], policy, 'pane-closed')).toThrow('occupancy');
  expect(() => verifyPool([{...pane(1), visible: false}], policy, 'tab-hidden')).toThrow('ownership');
  expect(() => verifyPool([oldest], {...policy, actual: 'dom', fallback: 'dom'}, 'final')).toThrow('backend');
  expect(() => verifyPool([pane(1)], {...policy, actual: 'canvas'}, 'final')).toThrow('fallback run');
});

test('context loss schedules a retry, then the same owner recovers after the cooldown', () => {
  const lost = {...pane(1, 'canvas'), failureCount: 1, retryPending: true, lastFailureAt: 1000};
  verifyPool([lost, pane(2)], policy, 'context-lost');
  expect(() => verifyPool([lost, {...pane(2, 'canvas'), visible: false}], policy, 'context-lost')).toThrow(
    'visible owners'
  );
  expect(() => verifyPool([lost, pane(2, 'canvas')], policy, 'context-lost')).toThrow('occupancy');
  expect(() => verifyPool([pane(1), pane(2)], policy, 'context-lost')).toThrow('occupancy');
  verifyCooldown(lost, 'canvas');
  expect(() => verifyCooldown({...lost, retryPending: false}, 'canvas')).toThrow('retry');
  expect(() => verifyCooldown({...lost, cooldownMs: 100}, 'canvas')).toThrow('cooldown');
  const acquisition = {uid: lost.uid, failedAt: 1000, acquiredAt: 1500};
  const recovered = {...pane(1), observedAt: 2000, acquisition};
  verifyReacquisition(lost, recovered);
  expect(() => verifyReacquisition(lost, pane(1))).toThrow('Missing acquisition');
  for (const [patch, reason] of [
    [{uid: 'other'}, 'Wrong acquisition'],
    [{failedAt: 999}, 'Different failure'],
    [{acquiredAt: 2001}, 'after recovery']
  ] as const) {
    expect(() => verifyReacquisition(lost, {...recovered, acquisition: {...acquisition, ...patch}})).toThrow(reason);
  }
  expect(() => verifyReacquisition(lost, pane(2))).toThrow('Different pane');
  expect(() => verifyReacquisition(lost, {...recovered, acquisition: {...acquisition, acquiredAt: 1499}})).toThrow(
    'Premature'
  );
});

test('narrow splits select the wrapped suffix without including the next record', () => {
  const lines = ['P4172683', '-1', 'P4172683', '-2'].map((text, index) => ({
    isWrapped: index % 2 === 1,
    translateToString: () => text
  }));
  let selected = '';
  const mounted = {
    props: {uid: 'wrapped', webGLRendererMaxContexts: 2},
    term: {
      cols: 8,
      rows: 6,
      buffer: {active: {length: lines.length, getLine: (index: number) => lines[index]}},
      select: (x: number, y: number, length: number) => {
        expect([x, y]).toEqual([0, 0]);
        selected = lines
          .map((line) => line.translateToString())
          .join('')
          .slice(0, length);
      },
      getSelection: () => selected
    }
  };
  expect(readMountedRecords([mounted])).toEqual([{uid: 'wrapped', records: ['P4172683-1', 'P4172683-2']}]);
  expect(selectMountedRecord([mounted], {uid: 'wrapped', length: 'P4172683-1'.length})).toBe('P4172683-1');
});

test('initial selection follows the fit and never repairs an established pane', async () => {
  const original = pane(1);
  const added = {...pane(2), rows: 14, selection: ''};
  const expected = new Map([[original.uid, expectedPane(original)]]);
  const calls: string[] = [];
  const ports = {
    settle: async (uid: string) => {
      expect(uid).toBe(added.uid);
      await Promise.resolve();
      calls.push('fit');
      added.rows = 15;
      original.selection = '';
    },
    select: async ({uid, length}: {uid: string; length: number}) => {
      expect(length).toBe(added.records[0].length);
      calls.push(uid);
      expect(added.rows).toBe(15);
      return added.records[0];
    }
  };
  await selectNewPane([original, added], expected, ports);
  expect(() => verifyPane(original, expectedPane(original))).toThrow('Lost selection');
  await expect(selectNewPane([original, added], expected, ports)).rejects.toThrow('one new pane');
  expect(calls).toEqual(['fit', added.uid]);
});

test('tab-close readiness requires the matching proposal on each surviving UID', () => {
  const owners = ['uid-1', 'uid-2', 'uid-3'];
  const last = pane(3);
  const ready = (p: PaneState) => allPanesFitted([p, pane(1), pane(2)], owners);
  expect(ready(last)).toBe(true);
  expect(ready({...last, rows: 13})).toBe(false);
  expect(ready({...last, columns: 12})).toBe(false);
  expect(ready({...last, proposed: null})).toBe(false);
  expect(ready({...last, visible: false})).toBe(false);
  expect(ready(pane(2))).toBe(false);
  expect(allPanesFitted([pane(1), pane(2)], owners)).toBe(false);
});

for (const coalesced of [false, true]) {
  test(`tab close keeps selection checks with coalesced-close=${coalesced}`, async () => {
    const flags = coalesced ? ['--coalesced-close'] : [];
    const options = poolOptions([...command, 'dom', '6.0', ...flags]);
    const state = {...pane(1), rows: 13};
    const owner = expectedPane(state);
    const events: string[] = [];
    const ports = {
      settle: async () => {
        events.push('fit');
        await Promise.resolve();
        state.rows = 15;
      },
      record: async (name: string) => {
        events.push(name);
        verifyPane(state, owner);
        return [state];
      }
    };
    await observeTabClose([owner.uid], options.coalescedClose, ports);
    expect(events).toEqual(coalesced ? ['tab-closed'] : ['fit', 'tab-closed']);
    expect(state.rows).toBe(coalesced ? 13 : 15);
    state.selection = '';
    await expect(observeTabClose([owner.uid], options.coalescedClose, ports)).rejects.toThrow('Lost selection');
  });
}

const lostPane = {...pane(1, 'canvas'), failureCount: 1, retryPending: true, lastFailureAt: 1000};

test('reacquisition requires the original WebGL backend', () => {
  expect(() => verifyReacquisition(lostPane, pane(1, 'canvas'))).toThrow('WebGL did not recover');
});

test('reacquisition clears the failure count', () => {
  expect(() => verifyReacquisition(lostPane, {...pane(1), failureCount: 1})).toThrow('Failure count was not reset');
});

test('reacquisition clears the retry timer', () => {
  expect(() => verifyReacquisition(lostPane, {...pane(1), retryPending: true})).toThrow('Unexpected pending retry');
});

test('the lost pane must detach before cooldown', () => {
  expect(() => verifyCooldown({...lostPane, backend: 'dom'}, 'canvas')).toThrow('Context did not detach');
});

test('fallback must release its live context', () => {
  const leaking = {...pane(1, 'canvas'), hasContext: true};
  expect(() => verifyPool([leaking], {...policy, actual: 'canvas'}, 'final')).toThrow(
    'Fallback retained a live context'
  );
});

test('pressure requires every split to be visible', () => {
  const hidden = {...pane(1, 'canvas'), visible: false};
  expect(() => verifyPressure([hidden, pane(2), pane(3)], policy, hidden.uid)).toThrow('Split pane hidden');
});

test('new pane cannot reuse an existing PTY owner', async () => {
  const old = pane(1);
  const added = {...old, uid: 'new'};
  const owners = new Map([[old.uid, expectedPane(old)]]);
  const ports = {settle: async () => {}, select: async () => old.selection};
  await expect(selectNewPane([old, added], owners, ports)).rejects.toThrow('Reused PTY owner');
});

test('same records under a changed UID fail identity validation', () => {
  expect(() => verifyPane({...pane(1), uid: 'other'}, expectedPane(pane(1)))).toThrow('Changed pane UID');
});

test('malformed first PTY record cannot establish an owner', () => {
  expect(() => expectedPane({...pane(1), records: ['P42-2']})).toThrow('Malformed first PTY record');
});

const propertyOptions = {numRuns: fastCheckRunCount(), seed: 349};

test('pressure evicts only the oldest visible UID in every enumeration order', () => {
  const order = fc.shuffledSubarray([0, 1, 2], {minLength: 3});
  fc.assert(
    fc.property(fc.integer({min: 1, max: 999_999}), order, (pid, indices) => {
      const oldest = pane(pid, 'canvas');
      const visible = [oldest, pane(pid + 1), pane(pid + 2)];
      const states = indices.map((index) => visible[index]);
      verifyPressure(states, policy, oldest.uid);
      for (const other of visible.slice(1)) {
        expect(() => verifyPressure(states, policy, other.uid)).toThrow('Least recently visible');
      }
    }),
    propertyOptions
  );
});

function checkOccupancy(visible: boolean, count: number, step: string) {
  const slots = visible ? Math.min(count, policy.cap) : 0;
  const states = Array.from({length: count}, (_, i) => ({
    ...pane(i + 1, i < slots ? 'webgl' : 'canvas'),
    visible
  }));
  verifyPool(states, policy, step);
  const wrong = [{...pane(1, slots ? 'canvas' : 'webgl'), visible}, ...states.slice(1)];
  expect(() => verifyPool(wrong, policy, step)).toThrow(slots ? 'occupancy' : 'ownership');
}

test('occupancy follows visible demand through random tab and split transitions', () => {
  const transition = fc.constantFrom('hide', 'restore', 'close', 'reopen');
  fc.assert(
    fc.property(fc.array(transition, {minLength: 1, maxLength: 25}), (steps) => {
      let visible = true;
      let count = 3;
      for (const step of steps) {
        if (step === 'hide') visible = false;
        if (step === 'restore') visible = true;
        if (step === 'close') count = Math.max(1, count - 1);
        if (step === 'reopen') count = Math.min(3, count + 1);
        checkOccupancy(visible, count, step);
      }
    }),
    propertyOptions
  );
});

test('reacquisition admits exactly the elapsed cooldown boundary and later times', () => {
  const epoch = fc.integer({min: 1, max: 2_000_000_000_000});
  const cooldown = fc.integer({min: 1, max: 60_000});
  const delta = fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({min: -1000, max: 1000}));
  fc.assert(
    fc.property(epoch, cooldown, delta, (lastFailureAt, cooldownMs, offset) => {
      const acquiredAt = lastFailureAt + cooldownMs + offset;
      const acquisition = {uid: lostPane.uid, failedAt: lastFailureAt, acquiredAt};
      const check = () =>
        verifyReacquisition(
          {...lostPane, lastFailureAt, cooldownMs},
          {...pane(1), observedAt: acquiredAt + 1500, acquisition}
        );
      if (acquiredAt - lastFailureAt >= cooldownMs) check();
      else expect(check).toThrow('Premature reacquisition');
    }),
    propertyOptions
  );
});

test('tab coverage hides all splits and releases slots before reopening', () => {
  const hidden = [1, 2, 3].map((id) => ({...pane(id, 'canvas'), visible: false}));
  verifyCoveredPanes([...hidden, pane(4)]);
  for (const bad of [
    {...hidden[2], visible: true},
    {...pane(3), visible: false}
  ]) {
    expect(() => verifyCoveredPanes([hidden[0], hidden[1], bad, pane(4)])).toThrow('Covered pane retained');
  }
  verifyClosedPane([pane(1), pane(2)], hidden[2].uid);
  expect(() => verifyClosedPane([pane(1), pane(3)], hidden[2].uid)).toThrow('Closed pane retained');
});

test('pending retry closure settles both original survivors before checking their pinned output', async () => {
  const before = [pane(1), pane(2), pane(3, 'canvas')];
  const expected = new Map(before.map((state) => [state.uid, expectedPane(state)]));
  const events: string[] = [];
  const second = {...pane(2), columns: 13, proposed: {cols: 13, rows: 15}};
  const capture = (survivors: PaneState[]) =>
    observePendingRetryClose(before, 'uid-3', {
      settle: async (uids) => {
        expect(uids).toEqual(['uid-1', 'uid-2']);
        events.push('settle');
      },
      record: async (name) => {
        events.push(name);
        verifyCheckpoint({name, panes: survivors, closed: ['uid-3']}, policy, expected);
        return survivors;
      }
    });

  await capture([second, pane(1)]);
  expect(events).toEqual(['settle', 'pending-retry-closed']);
  await expect(capture([{...second, selection: ''}, pane(1)])).rejects.toThrow('Lost selection in uid-2');
  await expect(capture([second, {...pane(1), records: pane(2).records}])).rejects.toThrow('PTY record in uid-1');
  await expect(capture([second, pane(3)])).rejects.toThrow('Closed pane retained');
  await expect(capture([second, second])).rejects.toThrow('surviving pane UIDs');
  await expect(capture([second])).rejects.toThrow('surviving pane UIDs');
  await expect(capture([{...second, columns: 7}, pane(1)])).rejects.toThrow('geometry changed');
});

test('loss at capacity preserves the oldest owner and rejects competing waiters', () => {
  const active = {...pane(2), active: true};
  expect(recoveryTarget([pane(1), active], 2)).toBe(active);
  expect(() => recoveryTarget([pane(1), active, pane(3, 'dom')], 2)).toThrow('one pane per slot');
  expect(() => recoveryTarget([pane(1), pane(2)], 2)).toThrow('No active WebGL');
});

test('an over-cap checkpoint cannot drop the fallback owner even with both WebGL slots filled', () => {
  const panes = [pane(1, 'canvas'), pane(2), pane(3)];
  const expected = new Map(panes.map((state) => [state.uid, expectedPane(state)]));
  verifyCheckpoint({name: 'over-cap', panes}, policy, expected);
  expect(() => verifyCheckpoint({name: 'over-cap', panes: panes.slice(1)}, policy, expected)).toThrow(
    'surviving pane UIDs'
  );
});
