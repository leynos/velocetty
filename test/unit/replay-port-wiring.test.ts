/**
 * @file Prove replay and soak orchestration uses its supplied ports.
 * Fake adapters exercise `runReplay` and `runSoak` without launching Electron,
 * checking the wiring between the runner, pass and soak modules.
 */
import {expect, test} from 'bun:test';
import {runReplay} from '../replay/run';
import type {Pass, SoakSession as Session} from '../replay/replay-passes';
import {runSoak} from '../replay/replay-soak';
import {uncalled, asTestDouble, replayTestRequest, unusedPorts} from '../testUtils/replay-request';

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
  const ports = unusedPorts();
  const request = replayTestRequest(ports, events);

  await runReplay(request, {
    visible: async (pass) => {
      expect(pass.session.visible).toBe(ports.visible);
      expect(pass.session.commands).toEqual({prepare: ports.commands.prepare});
      expect(pass.session.soak.deliverCheckpoint).toBe(ports.soak.deliverCheckpoint);
      expect(pass.session).not.toHaveProperty('destination');
      events.push('visible-pass');
    },
    soak: uncalled,
    loss: uncalled,
    recover: uncalled
  });

  expect(events).toEqual(['visible-pass', 'app-close', 'profile-cleanup']);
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
