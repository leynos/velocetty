/**
 * @file Exercise checkpoint recording and evidence failures without Electron or disk writes.
 * Pass deterministic pool-probe.ts samples and a pool-evidence.ts writer double to
 * pool-recorder.ts. Check that pool-checks.ts rejects invalid ownership and that
 * a secondary write failure cannot conceal the original scenario error.
 */
import {settleLayout} from '../replay/pool-input';
import {poolTimeouts} from '../replay/pool-options';
import {verifyFinalCheckpoint} from '../replay/pool-verification';
import {expect, spyOn, test} from 'bun:test';
import type {Page} from 'playwright';
import {expectedPane, verifyCheckpoint} from '../replay/pool-checks';
import type {PoolWriter} from '../replay/pool-evidence';
import {panes, type PaneState} from '../replay/pool-probe';
import {waitForCapacityPanes, createRecorder, runWithEvidence, saveOutcome} from '../replay/pool-recorder';

function pageDouble(value: unknown): Page {
  // SAFETY: this fake exposes only the Playwright operations required for read-only observation.
  return value as Page;
}
const now = () => 1234;
const policy = {capacityMs: 4321, cap: 2, actual: 'webgl', fallback: 'dom'};
const fallback: PaneState = {
  uid: 'a',
  cap: 2,
  columns: 7,
  rows: 15,
  proposed: {cols: 7, rows: 15},
  active: false,
  backend: 'dom',
  hasContext: false,
  visible: true,
  records: ['P1-1', 'P1-2', 'P1-3'],
  selection: 'P1-1',
  failureCount: 0,
  cooldownMs: 500,
  lastFailureAt: 0,
  observedAt: 1234,
  retryPending: false
};
const live: PaneState = {...fallback, backend: 'webgl', hasContext: true};

const negativeControls = {missingRecord: 'rejected', lostSelection: 'rejected', pendingRetry: 'rejected'} as const;

test('panes reads the injected renderer clock, records and selection without writing', async () => {
  const events: string[] = [];
  const buffer = {
    length: 3,
    getLine: (index: number) => ({isWrapped: false, translateToString: () => fallback.records[index]})
  };
  const mounted = Object.freeze({
    props: {uid: 'a', webGLRendererMaxContexts: 2},
    term: Object.freeze({
      cols: 7,
      rows: 15,
      buffer: {active: buffer},
      getSelection: () => fallback.selection,
      select: () => events.push('select'),
      write: () => events.push('write')
    }),
    fitAddon: {proposeDimensions: () => fallback.proposed},
    isPaneVisible: () => true,
    webglFailureCount: 0,
    webglLastFailureAt: 0,
    webglCooldownMs: 500,
    webglRetryTimer: null
  });
  const page = pageDouble({
    evaluate: async (callback: typeof now) => {
      expect(callback).toBe(now);
      events.push('clock');
      return callback();
    },
    evaluateHandle: async () => ({
      evaluate: async <T>(inspect: (items: (typeof mounted)[]) => T) => {
        events.push('read');
        return inspect([mounted]);
      },
      dispose: async () => {
        events.push('dispose');
      }
    })
  });
  expect(await panes(page, now)).toEqual([fallback]);
  expect(events).toEqual(['clock', 'read', 'read', 'dispose', 'dispose']);
});

const noWait = async () => {
  throw new Error('Unexpected wait');
};

test('fallback, loss and full occupancy keep their immediate sample', async () => {
  const states = [fallback];
  const source = {...policy, read: async () => states, wait: noWait};
  expect(await waitForCapacityPanes({...source, actual: 'dom'}, 'final')).toBe(states);
  expect(await waitForCapacityPanes(source, 'context-lost')).toBe(states);
  expect(await waitForCapacityPanes({...source, read: async () => [live]}, 'final')).toEqual([live]);
});

test('capacity wait retains the first ready sample, including an invalid excess', async () => {
  const excess = [live, {...live, uid: 'b'}, {...live, uid: 'c'}];
  const samples = [[fallback], [fallback], excess, [live]];
  const result = await waitForCapacityPanes(
    {
      ...policy,
      read: async () => samples.shift() ?? [],
      wait: async (poll, timeout) => {
        expect(timeout).toBe(policy.capacityMs);
        expect([await poll(), await poll()]).toEqual([false, true]);
      }
    },
    'final'
  );
  expect(result).toBe(excess);
  expect(() => verifyCheckpoint({name: 'final', panes: result}, policy, new Map())).toThrow('cap exceeded');
});

test('a missing slot fails at the named checkpoint deadline', async () => {
  const result = waitForCapacityPanes(
    {
      ...policy,
      read: async () => [fallback],
      wait: async (poll, timeout, message) => {
        expect(timeout).toBe(policy.capacityMs);
        expect(await poll()).toBe(false);
        throw new Error(message);
      }
    },
    'tab-restored'
  );
  await expect(result).rejects.toThrow('WebGL capacity did not recover at tab-restored');
});

test('the scenario validates pinned owners and routes all evidence through its writer', async () => {
  const writes: unknown[] = [];
  const writer: PoolWriter = {
    screenshot: async (name) => {
      writes.push(name);
    },
    json: async (name, data) => {
      writes.push([name, data]);
    }
  };
  const capture = createRecorder({...policy, read: async () => [live], wait: noWait}, writer);
  const checkpoint = await capture('final', [fallback]);
  expect(checkpoint).toEqual({name: 'final', mounted: [fallback], panes: [live], picture: 'final.png', webgl: 1});
  const expected = new Map([[live.uid, expectedPane(live)]]);
  verifyCheckpoint(checkpoint, policy, expected);
  expect(() => verifyCheckpoint(checkpoint, policy, new Map())).toThrow('Unknown pane UID');
  const dropped = {...checkpoint, panes: [{...live, selection: ''}]};
  expect(() => verifyCheckpoint(dropped, policy, expected)).toThrow('Lost selection');
  const cleanup = [
    {
      uid: 'closed',
      owned: false,
      hadRetry: false,
      hadContext: false,
      retainedSlot: false,
      retainedAddon: false,
      retryPending: false,
      canvasAttached: false,
      contextLost: null
    }
  ];
  const state = {expected, cleanup, checkpoints: [checkpoint]};
  const controls = verifyFinalCheckpoint({state, final: checkpoint.panes, actual: 'webgl'});
  expect(controls).toEqual(negativeControls);
  await expect(saveOutcome(writer, {checkpoints: [checkpoint]})).rejects.toThrow('Missing negative controls');
  await saveOutcome(writer, {checkpoints: [checkpoint], negativeControls: controls});
  await saveOutcome(writer, {checkpoints: [dropped]}, {observed: dropped.panes, error: new Error('lost')});
  expect(writes).toEqual([
    'final.png',
    ['report.json', {checkpoints: [checkpoint], negativeControls}],
    'failure.png',
    ['failure.json', {checkpoints: [dropped], observed: dropped.panes, error: 'Error: lost'}]
  ]);
});

test.serial('a failed report warns without replacing the original selection failure', async () => {
  const primary = new Error('Lost selection in a');
  const secondary = new Error('disk full');
  const writes: unknown[] = [];
  const writer: PoolWriter = {
    screenshot: async (name) => {
      writes.push(name);
    },
    json: async (name, data) => {
      writes.push([name, data]);
      throw secondary;
    }
  };
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await expect(
      runWithEvidence({
        writer,
        run: async () => {
          throw primary;
        },
        read: async () => [fallback],
        report: () => ({checkpoints: []})
      })
    ).rejects.toBe(primary);
    expect(writes).toEqual([
      'failure.png',
      ['failure.json', {checkpoints: [], observed: [fallback], error: 'Error: Lost selection in a'}]
    ]);
    expect(warn).toHaveBeenCalledWith('Secondary replay failure', {step: 'write report'}, secondary);
  } finally {
    warn.mockRestore();
  }
});

test('a successful scenario still fails if its report cannot be saved', async () => {
  const primary = new Error('report unavailable');
  const writes: string[] = [];
  const writer: PoolWriter = {
    screenshot: async (name) => {
      writes.push(name);
    },
    json: async (name) => {
      writes.push(name);
      if (name === 'report.json') throw primary;
    }
  };
  await expect(
    runWithEvidence({
      writer,
      run: async () => {},
      read: async () => [live],
      report: () => ({checkpoints: [], negativeControls})
    })
  ).rejects.toBe(primary);
  expect(writes).toEqual(['report.json', 'failure.png', 'failure.json']);
});

test('a failed failure-screenshot is recorded without hiding the primary error', async () => {
  const writes: unknown[] = [];
  const writer: PoolWriter = {
    screenshot: async () => {
      throw new Error('window closed');
    },
    json: async (name, data) => {
      writes.push([name, data]);
    }
  };
  await saveOutcome(
    writer,
    {checkpoints: []},
    {observed: null, observationError: 'page closed', error: new Error('lost')}
  );
  expect(writes).toEqual([
    [
      'failure.json',
      {
        checkpoints: [],
        observed: null,
        observationError: 'page closed',
        error: 'Error: lost',
        failureScreenshotError: 'Error: window closed'
      }
    ]
  ]);
});

test('layout waits for the fit delay supplied by the scenario', async () => {
  const observed: number[] = [];
  const page = pageDouble({evaluate: async (_operation: unknown, delay: number) => observed.push(delay)});
  await settleLayout(page, {...poolTimeouts, fitDebounceMs: 321, wait: noWait});
  expect(observed).toEqual([321]);
});
