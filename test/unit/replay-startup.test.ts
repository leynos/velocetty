/**
 * @file Retain replay failure evidence when fixture or Electron startup fails.
 * The runner must publish bounded errors and close partially created resources even before its first visible checkpoint.
 */
import {replayEvidence} from '../replay/run-evidence';
import {expect, spyOn, test} from 'bun:test';
import type {Page, ElectronApplication} from 'playwright';
import {mkdir, mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';
import {runReplay, selectPass} from '../replay/run';
import {localPtyFiles} from '../replay/pty-files';
import {visiblePorts} from '../replay/visible-ports';
import {replayPtyCommands} from '../replay/pty-runtime';
import {resetProbe} from '../replay/probe';
import {recovery} from '../replay/recovery';
import {createRecoveryObserver} from '../replay/recovery-observer';
import {recoveryEvidence, retainContextEvidence} from '../replay/recovery-evidence';
import {checkpointPassSteps} from '../replay/replay-checkpoints';
import {ReplayMismatch, assertFinalSentinel, verify} from '../replay/compare';

import {afterFailure} from '../replay/replay-profile';

test('a secondary cleanup failure retains its original error in the warning', async () => {
  const failure = new Error('cleanup failed');
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await afterFailure('close Electron', async () => {
      throw failure;
    });
    expect(warning).toHaveBeenCalledWith('Secondary replay failure', {step: 'close Electron'}, failure);
  } finally {
    warning.mockRestore();
  }
});

type Request = Parameters<typeof runReplay>[0];
type Ports = Request['ports'];
type RecoveryPorts = NonNullable<Parameters<typeof recovery>[1]>;
type Options = Ports['launch'] &
  Ports['evidence'] &
  Ports['clock'] &
  Ports['fixture'] & {ptyFiles: Ports['pty']} & Omit<Request['config'], 'pass'> & {
    mode?: Parameters<typeof selectPass>[0];
  } & Pick<Ports, 'visible' | 'commands' | 'soak'> &
  Omit<Request['launch'], 'seed'> &
  Pick<Request, 'observe'>;

const validFixture = () => readFile(new URL('../replay/fixtures/synthetic-v1/trace.bin', import.meta.url));

function options(destination: string, overrides: Partial<Options>): Request {
  const values: Options = {
    destination,
    dependencies: {xterm: 'test', nodePty: 'test', electronMksnapshot: 'test'},
    executablePath: 'unused-electron',
    entry: 'unused-entry',
    locale: 'C.UTF-8',
    createEvidence: replayEvidence,
    soakDurationMs: 600_000,
    fontConfigPath: 'unused-fonts.conf',
    rendererUtilsPath: 'unused-renderer-utils.js',
    ptyFiles: localPtyFiles,
    visible: visiblePorts,
    commands: {prepare: replayPtyCommands.prepare, resetProbe, recovery},
    soak: {...checkpointPassSteps, verify, assertFinalSentinel},
    now: () => 0,
    launchApp: async () => {
      throw new Error('Unexpected launch');
    },
    readFixture: validFixture,
    createProfile: async () => {
      throw new Error('Unexpected profile creation');
    },
    observe: {visible: () => {}, recovery: () => {}},
    ...overrides
  };
  const {
    executablePath,
    entry,
    locale,
    fontConfigPath,
    mode,
    rendererUtilsPath,
    soakDurationMs,
    observe,
    destination: folder,
    dependencies,
    now,
    ptyFiles,
    createEvidence,
    readFixture,
    ...launch
  } = values;
  return {
    launch: {executablePath, entry, locale, fontConfigPath, seed: '{}'},
    config: {destination: folder, dependencies, pass: selectPass(mode), rendererUtilsPath, soakDurationMs},
    observe,
    ports: {
      launch,
      clock: {now},
      fixture: {readFixture},
      border: {evidence: {difference: async () => {}, report: async () => {}}, logger: console},
      evidence: {createEvidence},
      pty: ptyFiles,
      visible: values.visible,
      commands: values.commands,
      soak: values.soak
    }
  };
}

async function withEvidence(check: (destination: string) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'replay-startup-'));
  try {
    await check(path.join(root, 'evidence'));
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}

async function failure(destination: string) {
  return JSON.parse(await readFile(path.join(destination, 'failure.json'), 'utf8'));
}

async function expectFailure(destination: string, overrides: Partial<Options>, message: string) {
  await expect(runReplay(options(destination, overrides))).rejects.toThrow(message);
  expect(await failure(destination)).toEqual({
    message,
    mode: overrides.mode ?? 'short',
    fixture: manifest.rawBytes
  });
}

async function expectProfileRemoved(home: string) {
  expect(home).not.toBe('');
  await expect(stat(home)).rejects.toThrow();
}

async function rejectionOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected replay to reject');
}

const unexpectedRecoveryPort = (): never => {
  throw new Error('Recovery should fail before using browser or report ports');
};

test('a missing fixture creates the evidence directory and records the read failure', async () => {
  await withEvidence(async (destination) => {
    await expectFailure(
      destination,
      {
        readFixture: async () => {
          throw new Error('Fixture unavailable');
        }
      },
      'Fixture unavailable'
    );
  });
});

test('a corrupt fixture records the digest failure without creating a profile', async () => {
  await withEvidence(async (destination) => {
    await expectFailure(
      destination,
      {mode: 'hidden', readFixture: async () => Buffer.from('corrupt')},
      'Fixture hash changed'
    );
  });
});

test('a failed profile factory records the startup failure', async () => {
  await withEvidence(async (destination) => {
    await expectFailure(
      destination,
      {
        createProfile: async () => {
          throw new Error('Profile creation failed');
        }
      },
      'Profile creation failed'
    );
  });
});

for (const {stage, message} of [
  {stage: 'launch', message: 'Electron launch failed'},
  {stage: 'seed', message: 'Profile seed failed'}
] as const) {
  test(`a failed ${stage} records failure and cleans the disposable profile`, async () => {
    await withEvidence(async (destination) => {
      let home = '';
      await expectFailure(
        destination,
        {
          createProfile: async () => {
            const profile = await createIsolatedE2EEnvironment();
            home = profile.tempHome;
            if (stage === 'launch') return profile;
            return {
              ...profile,
              seedFile: async () => {
                throw new Error(message);
              }
            };
          },
          launchApp: async () => {
            throw new Error(stage === 'launch' ? message : 'Unexpected launch');
          }
        },
        message
      );
      await expectProfileRemoved(home);
    });
  });
}

for (const mode of ['hidden', 'minimized', 'over-pool', '--soak', 'border', undefined] as const) {
  test(`dispatches and closes the ${mode ?? 'visible'} replay`, async () => {
    await withEvidence(async (destination) => {
      const events: string[] = [];
      const app: Pick<ElectronApplication, 'firstWindow' | 'close'> = {
        // SAFETY: Injected passes ignore the placeholder page and use no browser APIs.
        firstWindow: async () => ({}) as Page,
        close: async () => {
          events.push('close');
        }
      };
      const input = options(destination, {
        mode,
        createProfile: async () => {
          const profile = await createIsolatedE2EEnvironment();
          return {
            ...profile,
            cleanup: async () => {
              await profile.cleanup();
              events.push('cleanup');
            }
          };
        },
        // SAFETY: The injected passes never access browser APIs on the returned page.
        launchApp: async () => app as ElectronApplication,
        observe: {visible: () => {}, recovery: (report) => events.push(report.mode)}
      });
      await runReplay(input, {
        border: async () => {
          events.push('border');
        },
        visible: async () => {
          events.push('visible');
        },
        soak: async () => {
          events.push('soak');
        },
        recover: async (surface, selected) => {
          expect(surface).not.toHaveProperty('visible');
          expect(surface).not.toHaveProperty('soak');
          expect(Object.keys(surface.commands).toSorted()).toEqual(['prepare', 'recovery']);
          return {mode: selected, latency: null, after: {cursor: []}};
        }
      });
      const expected = mode === '--soak' ? 'soak' : (mode ?? 'visible');
      expect(events).toEqual([expected, 'close', 'cleanup']);
    });
  });
}

for (const stage of ['startup', 'replay'] as const) {
  test(`a rejected failure report preserves the original ${stage} error`, async () => {
    await withEvidence(async (destination) => {
      const original = new Error(`Failed during ${stage}`);
      const events: string[] = [];
      const fail = async (): Promise<never> => {
        throw original;
      };
      const app: Pick<ElectronApplication, 'firstWindow' | 'close'> = {
        firstWindow: fail,
        close: async () => {
          events.push('close');
          throw new Error('Electron close failed');
        }
      };
      const input = options(destination, {
        readFixture: stage === 'startup' ? fail : validFixture,
        createProfile: async () => {
          const profile = await createIsolatedE2EEnvironment();
          return {
            ...profile,
            cleanup: async () => {
              await profile.cleanup();
              events.push('cleanup');
            }
          };
        },
        // SAFETY: firstWindow fails before any renderer operation can start.
        launchApp: async () => app as ElectronApplication,
        createEvidence: (folder) => ({
          ...replayEvidence(folder),
          failure: async (_mode, _fixture, error) => {
            if (error === original) events.push('report');
            throw new Error('Unable to write failure.json');
          }
        })
      });
      await expect(runReplay(input)).rejects.toBe(original);
      expect(events).toEqual(stage === 'startup' ? ['report'] : ['report', 'close', 'cleanup']);
    });
  });
}

function unexpectedBrowser(): RecoveryPorts['scenario']['browser'] {
  return {
    surface: {
      hide: unexpectedRecoveryPort,
      visiblePaneCount: unexpectedRecoveryPort,
      nextFrame: unexpectedRecoveryPort
    },
    terminal: {
      snapshot: unexpectedRecoveryPort,
      deliverSchedule: unexpectedRecoveryPort,
      waitForParser: unexpectedRecoveryPort,
      resetProbe: unexpectedRecoveryPort,
      sampleRestoreFrame: unexpectedRecoveryPort,
      paint: unexpectedRecoveryPort,
      picture: unexpectedRecoveryPort
    },
    queries: {readLocale: unexpectedRecoveryPort},
    telemetry: {
      liveContexts: unexpectedRecoveryPort,
      metadata: unexpectedRecoveryPort,
      settledContexts: unexpectedRecoveryPort
    }
  };
}

test('the runner retains the recovery mismatch when its context journal cannot be written', async () => {
  await withEvidence(async (destination) => {
    const expected = {cells: 'stable', picture: 'fresh'};
    const actual = {...expected, picture: 'stale'};
    const difference = {cells: false, picture: true};
    const mismatch = new ReplayMismatch('cleanup', expected, actual, difference);
    await mkdir(destination, {recursive: true});
    // A directory at the journal filename makes the real writeFile operation fail on every platform.
    await mkdir(path.join(destination, 'hidden-contexts.json'));
    const app: Pick<ElectronApplication, 'firstWindow' | 'close'> = {
      // SAFETY: The injected scenario fails before the recovery composition calls a browser port.
      firstWindow: async () => ({}) as Page,
      close: async () => {}
    };
    const recoveryPorts: RecoveryPorts = {
      evidence: {
        createJournal: recoveryEvidence,
        retain: retainContextEvidence,
        createObserver: createRecoveryObserver
      },
      scenario: {
        browser: unexpectedBrowser(),
        drive: async () => {
          throw mismatch;
        },
        reference: unexpectedRecoveryPort,
        fonts: unexpectedRecoveryPort
      },
      report: {measure: unexpectedRecoveryPort, verify: unexpectedRecoveryPort}
    };
    const input = options(destination, {
      mode: 'hidden',
      createProfile: () => createIsolatedE2EEnvironment(),
      // SAFETY: The injected scenario fails before any Electron page API is used.
      launchApp: async () => app as ElectronApplication,
      commands: {
        prepare: async () => async () => {},
        resetProbe,
        recovery: (request) => recovery(request, recoveryPorts)
      }
    });
    const thrown = await rejectionOf(runReplay(input));
    expect(thrown).toBeInstanceOf(AggregateError);
    if (!(thrown instanceof AggregateError)) throw new Error('Expected aggregate recovery and journal errors');
    expect(thrown.cause).toBe(mismatch);
    expect(thrown.errors[0]).toBe(mismatch);
    const journalError = thrown.errors[1];
    if (!(journalError instanceof Error)) throw new Error('Expected a real context journal write error');

    const report = await failure(destination);
    expect(report.mode).toBe('hidden');
    expect(report.errors).toEqual([mismatch.message, journalError.message.slice(0, 1000)]);
    expect(report.mismatch).toMatchObject({checkpoint: 'cleanup', expected, actual, difference});
  });
});
