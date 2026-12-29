/**
 * @file Check the pool replay's expectations independently of Electron and real PTY timing.
 * The mounted probe applies these checks to every checkpoint in context-pool.ts.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {poolArgs, poolOptions, poolProfile, shellCommand} from '../replay/pool-launch';
import {
  expectedPane,
  selectNewPane,
  verifyPane,
  verifyCooldown,
  verifyReacquisition,
  verifyPool,
  verifyPressure
} from '../replay/pool-checks';
import {selectMountedRecord, type PaneState} from '../replay/pool-probe';

const command = ['results', 'packaged', 'hyper'];
const policy = {cap: 2, actual: 'webgl', fallback: 'canvas'};
function pane(pid: number, backend: PaneState['backend'] = 'webgl'): PaneState {
  return {
    uid: `uid-${pid}`,
    cap: 2,
    columns: 7,
    rows: 15,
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
  verifyCooldown(lost, 'canvas');
  expect(() => verifyCooldown({...lost, retryPending: false}, 'canvas')).toThrow('retry');
  expect(() => verifyCooldown({...lost, cooldownMs: 100}, 'canvas')).toThrow('cooldown');
  verifyReacquisition(lost, pane(1));
  expect(() => verifyReacquisition(lost, pane(2))).toThrow('Different pane');
  expect(() => verifyReacquisition(lost, {...pane(1), observedAt: 1499})).toThrow('Premature');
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
  expect(selectMountedRecord([mounted], 'wrapped')).toBe('P4172683-1');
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
    select: async (uid: string) => {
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
