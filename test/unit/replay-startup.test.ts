/** @file Retain replay failure evidence when fixture or Electron startup fails. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createIsolatedE2EEnvironment} from '../e2e/electron-e2e-helpers';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';
import {runReplay} from '../replay/run';
import {localPtyFiles} from '../replay/pty-files';

type Options = Parameters<typeof runReplay>[0];

const validFixture = () => readFile(new URL('../replay/fixtures/synthetic-v1/trace.bin', import.meta.url));

function options(destination: string, overrides: Partial<Options>): Options {
  return {
    destination,
    executablePath: 'unused-electron',
    entry: 'unused-entry',
    locale: 'C.UTF-8',
    fontConfigPath: 'unused-fonts.conf',
    rendererUtilsPath: 'unused-renderer-utils.js',
    ptyFiles: localPtyFiles,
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
