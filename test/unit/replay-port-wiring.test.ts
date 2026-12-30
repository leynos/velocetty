/**
 * @file Prove replay and soak orchestration uses its supplied ports.
 * Fake adapters exercise `runReplay` and `runSoak` without launching Electron,
 * checking the wiring between the runner, pass and soak modules.
 */
import {expect, test} from 'bun:test';
import {readFile} from 'node:fs/promises';
import type {ElectronApplication, Page} from 'playwright';
import type {ReplayRequest} from '../replay/run';
import {borderTrace} from '../replay/border-trace';
import {setup} from '../replay/replay-profile';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import {runReplay} from '../replay/run';
import type {Pass, SoakSession as Session} from '../replay/replay-passes';
import {runSoak} from '../replay/replay-soak';
import type {replayEvidence} from '../replay/run-evidence';

const uncalled = async () => {
  throw new Error('Unexpected real adapter call');
};
type InjectedPorts = Pick<ReplayRequest['ports'], 'visible' | 'commands' | 'soak' | 'pty'>;

function asTestDouble<T>(value: unknown): T {
  // SAFETY: These fixtures expose only the ports exercised by each test; any omitted call fails immediately.
  return value as T;
}

function fakeEvidence(): ReturnType<typeof replayEvidence> {
  return {
    prepare: async () => '',
    checkpoint: async () => {},
    sample: async () => {},
    visualEnvironment: async () => {},
    startSoak: async () => {},
    soak: async () => {},
    visibleReport: async () => {},
    failure: async () => {}
  };
}

function replayTestRequest(ports: InjectedPorts, events: string[]): ReplayRequest {
  const page = asTestDouble<Page>({});
  const app = asTestDouble<ElectronApplication>({
    firstWindow: async () => page,
    close: async () => {
      events.push('app-close');
    }
  });
  const profile = {
    env: {},
    tempHome: 'fake-home',
    velocettyConfigDir: 'fake-config',
    hyperConfigDir: 'fake-hyper',
    seedFile: async () => 'fake-config/config.json5',
    cleanup: async () => {
      events.push('profile-cleanup');
    }
  };
  return {
    launch: {seed: '{}', executablePath: 'unused', entry: 'unused', locale: 'C', fontConfigPath: 'unused'},
    config: {
      pass: {kind: 'visible'},
      dependencies: {xterm: 'test', nodePty: 'test', electronMksnapshot: 'test'},
      destination: 'unused-evidence',
      rendererUtilsPath: 'unused-renderer-utils',
      soakDurationMs: 0
    },
    ports: {
      launch: {createProfile: async () => profile, launchApp: async () => app},
      fixture: {readFixture: () => readFile(new URL('../replay/fixtures/synthetic-v1/trace.bin', import.meta.url))},
      clock: {now: () => 0},
      pty: ports.pty,
      visible: ports.visible,
      commands: ports.commands,
      soak: ports.soak,
      border: {evidence: {difference: uncalled, report: uncalled}, logger: console},
      evidence: {createEvidence: fakeEvidence}
    },
    observe: {visible: () => {}, recovery: () => {}}
  };
}

function soakSamples(): Awaited<ReturnType<typeof import('../replay/replay-checkpoints').deliverAndRetainPass>> {
  return [
    {
      id: 'last',
      state: {
        lines: [{wrapped: false, text: 'FINAL', cells: []}],
        columns: 1,
        rows: 1,
        buffer: 'normal',
        cursor: [0, 0],
        scrollback: 0,
        writes: [{data: 'done', lag: 4}],
        frames: [16],
        font: 'test',
        scale: 1
      },
      schedule: {requested: [], emitted: [], shellLocale: {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'}},
      filmstrip: [],
      signature: {cells: 'cells', picture: 'picture'},
      contexts: 0,
      attempts: 1,
      delayed: false,
      picture: 'picture'
    }
  ];
}

function soakTestSession(events: string[]): Session {
  const metadata = async () => {
    events.push('memory-metadata');
    return asTestDouble<Awaited<ReturnType<Session['visible']['reader']['metadata']>>>({memory: [123]});
  };
  const times = [0, 0, 0, 1];
  return asTestDouble<Session>({
    app: asTestDouble<Session['app']>({}),
    page: asTestDouble<Session['page']>({}),
    rendererUtilsPath: 'fake-utils',
    lang: 'C',
    now: () => times.shift() ?? 1,
    commands: {resetProbe: async () => events.push('reset')},
    visible: asTestDouble<Session['visible']>({
      commands: {paint: async () => events.push('paint')},
      reader: {metadata},
      references: {
        baseline: [],
        fixture: {finalSentinel: 'FINAL', expectedCheckpoints: [{id: 'last', byteOffset: 1, prefixSha256: 'unused'}]}
      }
    }),
    soak: {
      deliverCheckpoint: async () => {
        events.push('deliver');
        return {schedule: {requested: [], emitted: []}, filmstrip: []};
      },
      readLocale: async () => {
        events.push('read-locale');
        return {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'};
      },
      readCheckpoint: async () => {
        events.push('read');
        const sample = soakSamples()[0];
        return sample.state;
      },
      verifyCheckpointDelivery: () => {
        events.push('verify-delivery');
      },
      paintAndMeasureCheckpoint: async () => {
        events.push('paint-measure');
        const sample = soakSamples()[0];
        return {
          sample,
          frame: {
            first: Buffer.from('first'),
            latest: Buffer.from('last'),
            picture: 'picture',
            attempts: 1,
            delayed: false
          }
        };
      },
      verify: () => events.push('verify'),
      assertFinalSentinel: (state: {lines: readonly {text: string}[]}, sentinel: string) => {
        events.push(`sentinel:${sentinel}`);
        if (!state.lines.some((line) => line.text.includes(sentinel))) throw new Error('Sentinel missing');
      }
    }
  });
}

function soakEvidence(events: string[], retained: unknown[]): Pass['evidence'] {
  return asTestDouble<Pass['evidence']>({
    startSoak: async () => {
      events.push('start');
    },
    checkpoint: async (value: {stage: string}) => {
      events.push(`checkpoint:${value.stage}`);
    },
    sample: async () => {
      events.push('retain');
    },
    soak: async (runs: unknown) => {
      retained.push(runs);
    }
  });
}

test('runReplay passes the injected visible, command and soak ports to its pass', async () => {
  const events: string[] = [];
  const ports = {
    visible: asTestDouble<ReplayRequest['ports']['visible']>({label: 'fake visible'}),
    commands: {prepare: uncalled, resetProbe: uncalled, recovery: uncalled},
    soak: {
      deliverCheckpoint: uncalled,
      readCheckpoint: uncalled,
      readLocale: uncalled,
      verifyCheckpointDelivery: uncalled,
      paintAndMeasureCheckpoint: uncalled,
      verify: uncalled,
      assertFinalSentinel: uncalled
    },
    pty: asTestDouble<ReplayRequest['ports']['pty']>({})
  } satisfies InjectedPorts;
  const request = replayTestRequest(ports, events);

  await runReplay(request, {
    border: uncalled,
    visible: async (pass) => {
      expect(pass.session.visible).toBe(ports.visible);
      expect(pass.session.commands).toEqual({prepare: ports.commands.prepare});
      expect(pass.session.soak.deliverCheckpoint).toBe(ports.soak.deliverCheckpoint);
      expect(pass.session).not.toHaveProperty('destination');
      events.push('visible-pass');
    },
    soak: uncalled,
    recover: uncalled
  });

  expect(events).toEqual(['visible-pass', 'app-close', 'profile-cleanup']);
});

function borderRequest(events: string[]) {
  const request = replayTestRequest(
    {
      visible: asTestDouble<ReplayRequest['ports']['visible']>({}),
      commands: {prepare: uncalled, resetProbe: uncalled, recovery: uncalled},
      soak: {
        deliverCheckpoint: uncalled,
        readCheckpoint: uncalled,
        readLocale: uncalled,
        verifyCheckpointDelivery: uncalled,
        paintAndMeasureCheckpoint: uncalled,
        verify: uncalled,
        assertFinalSentinel: uncalled
      },
      pty: asTestDouble<ReplayRequest['ports']['pty']>({})
    },
    events
  );
  request.launch.backend = 'dom';
  request.config.pass = {kind: 'border', passes: 20};
  return request;
}

test('the real border pass retains mismatches through the supplied writer', async () => {
  const events: string[] = [];
  const request = borderRequest(events);
  const ports: ReplayRequest['ports'] = {
    ...request.ports,
    commands: {
      ...request.ports.commands,
      prepare: async () => async () => {
        events.push('uninstall');
      }
    },
    border: {
      evidence: {
        difference: async () => {
          events.push('difference');
        },
        report: uncalled
      },
      logger: {log: uncalled, warn: uncalled},
      openBackendMonitor: async () => ({backend: 'DOM', transitions: async () => [], close: async () => []}),
      openProbe: async (_page, trial) => ({
        step: async () => {
          const first = borderTrace(trial).at(0);
          if (!first) throw new Error('missing checkpoint');
          return {...first.expected, base: first.expected.base + 1};
        },
        close: async () => {
          events.push('close');
        }
      })
    }
  };
  await expect(runReplay({...request, ports})).rejects.toThrow();
  expect(events).toEqual(['difference', 'close', 'uninstall', 'app-close', 'profile-cleanup']);
});

test('runReplay forwards border backend and stress count to the selected pass once', async () => {
  const events: string[] = [];
  const request = borderRequest(events);
  let selectedCount = 0;

  await runReplay(request, {
    border: async ({border, session}) => {
      selectedCount += 1;
      expect(border).toEqual({passes: 20, backend: 'dom'});
      expect(session.destination).toBe(request.config.destination);
      events.push('border-pass');
    },
    visible: uncalled,
    soak: uncalled,
    recover: uncalled
  });

  expect(selectedCount).toBe(1);
  expect(events).toEqual(['border-pass', 'app-close', 'profile-cleanup']);
});

test('runSoak uses supplied memory and reset adapters for repeated cycles', async () => {
  const events: string[] = [];
  const retained: unknown[] = [];

  await runSoak({
    session: soakTestSession(events),
    soakDurationMs: 1,
    evidence: soakEvidence(events, retained),
    onVisible: () => {}
  });

  expect(events).toEqual([
    'start',
    'paint',
    'checkpoint:delivery',
    'deliver',
    'read-locale',
    'read',
    'checkpoint:capture',
    'verify-delivery',
    'paint-measure',
    'retain',
    'verify',
    'sentinel:FINAL',
    'memory-metadata',
    'reset',
    'paint',
    'checkpoint:delivery',
    'deliver',
    'read-locale',
    'read',
    'checkpoint:capture',
    'verify-delivery',
    'paint-measure',
    'retain',
    'verify',
    'sentinel:FINAL',
    'memory-metadata'
  ]);
  expect(retained).toHaveLength(2);
  expect(retained[1]).toMatchObject([
    {memory: [123], lag: [4], pictures: ['picture']},
    {memory: [123], lag: [4], pictures: ['picture']}
  ]);
});

test('DOM setup forwards its backend flags to the Electron launch port', async () => {
  let args: string[] | undefined;
  const options = {
    backend: 'dom',
    seed: '{}',
    executablePath: 'electron',
    entry: 'app',
    locale: 'C',
    fontConfigPath: 'fonts.conf'
  } as const;
  await expect(
    setup(options, {
      createProfile: createIsolatedE2EEnvironment,
      launchApp: async (request) => {
        args = request?.args;
        throw new Error('launch observed');
      }
    })
  ).rejects.toThrow('launch observed');
  expect(args).toContain('--disable-gpu');
  expect(args).not.toContain('--use-angle=swiftshader');
});
