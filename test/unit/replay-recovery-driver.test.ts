/**
 * @file Prove recovery telemetry and restore observations use injected browser ports.
 * The fake page and application have no browser methods, so a direct adapter
 * call fails instead of silently bypassing the supplied ports.
 */
import {expect, test} from 'bun:test';
import {readShellLocale} from '../replay/pty';
import type {ElectronApplication, Page} from 'playwright';
import {z} from 'zod';
import {
  driveRecoveryScenario,
  runReferenceReplay,
  type RecoveryBrowserPorts,
  type RecoveryInput
} from '../replay/recovery-driver';
import {assertPressure} from '../replay/recovery-verdict';
import {settledContexts} from '../replay/settled-contexts';
import type {snapshot} from '../replay/probe';
import type {PtyFiles} from '../replay/pty-files';
import type {RecoveryObserver} from '../replay/recovery-observer';

type ReplayState = Awaited<ReturnType<typeof snapshot>>;

function makeState(): ReplayState {
  return {
    writes: [],
    lines: [],
    cursor: [0, 0],
    columns: 80,
    rows: 24,
    buffer: 'normal',
    scrollback: 0,
    frames: [],
    font: 'fixture',
    scale: 1
  };
}

function makePtyFiles(): PtyFiles {
  return {
    copyFile: async () => {},
    symlink: async () => {},
    writeFile: async () => {},
    readText: async () => JSON.stringify({LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'}),
    exists: async () => false,
    executablePath: 'bun'
  };
}

function makeInput(): RecoveryInput {
  return {
    // SAFETY: Every browser and application operation is intercepted by the injected fakes.
    app: z.custom<ElectronApplication>(() => true).parse({}),
    // SAFETY: Every browser and application operation is intercepted by the injected fakes.
    page: z.custom<Page>(() => true).parse({}),
    home: '/unused',
    mode: 'over-pool',
    trace: Buffer.from('trace'),
    now: () => 42,
    rendererUtilsPath: '/unused/renderer-utils.js',
    lang: 'C.UTF-8',
    ptyFiles: makePtyFiles()
  };
}

function makePorts(calls: Record<string, number>, order: string[] = []): RecoveryBrowserPorts {
  const count = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
    order.push(name);
  };
  const schedule = {requested: [], emitted: []};
  const state = makeState();
  return {
    surface: {
      hide: async () => {
        count('hide');
        return async () => count('restore');
      },
      visiblePaneCount: async () => {
        count('visiblePaneCount');
        return 1;
      },
      nextFrame: async () => count('nextFrame')
    },
    terminal: {
      snapshot: async () => {
        count('snapshot');
        return state;
      },
      deliverSchedule: async () => {
        count('deliverSchedule');
        return schedule;
      },
      waitForParser: async () => count('waitForParser'),
      resetProbe: async () => count('resetProbe'),
      sampleRestoreFrame: async () => {
        count('sampleRestoreFrame');
        const index = calls.sampleRestoreFrame - 1;
        return {image: Buffer.from(`frame-${index}`), hash: `frame-${index}`, elapsed: index};
      },
      paint: async () => count('paint'),
      picture: async () => {
        count('picture');
        return Buffer.from('restored-picture');
      }
    },
    queries: {
      readLocale: async (home, files) => {
        count('readLocale');
        return readShellLocale(home, files);
      }
    },
    telemetry: {
      liveContexts: async () => {
        count('liveContexts');
        return 1;
      },
      metadata: async () => {
        count('metadata');
        return {contexts: {current: 1, peak: 1}, fallbacks: {}, unownedWebGL: 0};
      },
      settledContexts: (...args) => {
        count('settledContexts');
        return settledContexts(...args);
      }
    }
  };
}

test('restore telemetry reads use the injected browser ports throughout recovery', async () => {
  const calls: Record<string, number> = {};
  const order: string[] = [];
  const observations: string[] = [];
  const contextEvents: unknown[] = [];
  const observe: RecoveryObserver = async (entry) => {
    if ('stage' in entry) {
      observations.push(entry.stage);
      return;
    }
    contextEvents.push(entry);
  };

  const scenario = await driveRecoveryScenario(makeInput(), observe, makePorts(calls, order));

  expect(scenario.pressure.schedule).toMatchObject({shellLocale: {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'}});
  expect(observations).toEqual([
    'hide',
    'delivery',
    'restore',
    ...Array.from({length: 8}, () => 'restore'),
    'settled-capture',
    'telemetry'
  ]);
  expect(calls).toMatchObject({
    hide: 1,
    restore: 1,
    visiblePaneCount: 1,
    deliverSchedule: 1,
    readLocale: 1,
    waitForParser: 1,
    sampleRestoreFrame: 8,
    picture: 1,
    snapshot: 2,
    settledContexts: 1
  });
  expect(calls.liveContexts).toBeGreaterThanOrEqual(5);
  expect(calls.metadata).toBe(3);
  // Context telemetry runs concurrently and can interleave with a paint.
  const captures: string[] = order.filter((event) => event === 'paint' || event === 'sampleRestoreFrame');
  expect(captures.slice(0, 16)).toEqual(Array.from({length: 8}, () => ['paint', 'sampleRestoreFrame']).flat());
  expect(order.indexOf('deliverSchedule')).toBeLessThan(order.indexOf('snapshot'));
  expect(order.indexOf('snapshot')).toBeLessThan(order.indexOf('readLocale'));
  expect(order.indexOf('readLocale')).toBeLessThan(order.indexOf('restore'));
  expect(scenario.restoredContexts).toBe(1);
  expect(contextEvents).toContainEqual({type: 'context', channel: 'initial', count: 1});
  expect(contextEvents).toContainEqual({type: 'context', channel: 'delivery', count: 1});
  expect(contextEvents).toContainEqual({type: 'pair', pair: {mounted: 1, reported: 1, unownedWebGL: 0}});
});

test('reference replay uses the same injected browser ports for reset, delivery and capture', async () => {
  const calls: Record<string, number> = {};
  const order: string[] = [];

  await runReferenceReplay(makeInput(), makePorts(calls, order));

  expect(calls).toMatchObject({resetProbe: 1, paint: 2, deliverSchedule: 1, picture: 1, snapshot: 1});
  expect(order.indexOf('resetProbe')).toBeLessThan(order.indexOf('paint'));
  expect(order.indexOf('paint')).toBeLessThan(order.indexOf('deliverSchedule'));
  expect(order.indexOf('deliverSchedule')).toBeLessThan(order.indexOf('picture'));
});

for (const failure of ['missing', 'incomplete']) {
  test(`recovery rejects ${failure} writer locale after delivery`, async () => {
    const calls: Record<string, number> = {};
    const input = makeInput();
    input.ptyFiles.readText = async () => {
      if (failure === 'missing') throw new Error('missing writer locale');
      return '{}';
    };
    await expect(driveRecoveryScenario(input, async () => {}, makePorts(calls))).rejects.toThrow(
      failure === 'missing' ? 'missing writer locale' : 'Writer locale mismatch'
    );
    expect(calls.deliverSchedule).toBe(1);
    expect(calls.restore).toBeUndefined();
  });
}

test('a transient second context during delivery fails the one-slot verdict', async () => {
  const ports = makePorts({}, []);
  let reads = 0;
  const telemetry = {...ports.telemetry, liveContexts: async () => (++reads === 2 ? 2 : 1)};
  const result = await driveRecoveryScenario(makeInput(), async () => {}, {...ports, telemetry});
  expect(result.pressure.counts).toContain(2);
  expect(result.pressure.peak).toBe(2);
  expect(result.sampledPeak).toBe(2);
  expect(() =>
    assertPressure({
      mode: 'hidden',
      panes: result.panes,
      contexts: result.contexts,
      restoredContexts: result.restoredContexts,
      counts: result.pressure.counts,
      sampledPeak: result.sampledPeak,
      evictions: 0
    })
  ).toThrow('Live WebGL cap exceeded');
});
