/** @file Supply isolated Electron and profile ports for replay wiring tests. */
import {readFile} from 'node:fs/promises';
import type {ElectronApplication, Page} from 'playwright';
import type {ReplayRequest} from '../replay/run';
import type {replayEvidence} from '../replay/run-evidence';

export const uncalled = async () => {
  throw new Error('Unexpected real adapter call');
};
export type InjectedPorts = Pick<ReplayRequest['ports'], 'visible' | 'commands' | 'soak' | 'pty'>;

export function asTestDouble<T>(value: unknown): T {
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

export function replayTestRequest(ports: InjectedPorts, events: string[]): ReplayRequest {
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
      evidence: {createEvidence: fakeEvidence}
    },
    observe: {visible: () => {}, recovery: () => {}}
  };
}

/** Example: override only prepare and exerciseLoss to check loss teardown. */
export function unusedPorts() {
  return {
    visible: asTestDouble<ReplayRequest['ports']['visible']>({label: 'fake visible'}),
    commands: {prepare: uncalled, resetProbe: uncalled, recovery: uncalled, exerciseLoss: uncalled},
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
}
