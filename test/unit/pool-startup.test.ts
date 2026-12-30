/**
 * @file Check startup evidence before a renderer or probe is guaranteed.
 * Drive launch.ts through pool-launch.ts with disposable directories and Electron
 * doubles. Read the files produced by pool-evidence.ts to distinguish a missing
 * page from an empty observation, even when subsequent cleanup fails.
 */
import {expect, spyOn, test} from 'bun:test';
import {z} from 'zod';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import {runProbe, type RunProbePorts} from '../replay/launch';
import {poolLaunch, poolOptions} from '../replay/pool-launch';
import {poolWriter} from '../replay/pool-evidence';

test('screenshot capture fails explicitly before a page is available', async () => {
  await expect(poolWriter(undefined, 'unused').screenshot('failure.png')).rejects.toThrow(
    'Cannot capture a screenshot without an available page'
  );
});

// Each case spies on the shared console. Run them serially so failures in a
// neighbouring case cannot change the expected secondary warning count.
async function withRun(check: (directory: string) => Promise<void>, warnings = 0) {
  const root = await mkdtemp(path.join(tmpdir(), 'pool-startup-'));
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await check(path.join(root, 'run'));
    expect(warn).toHaveBeenCalledTimes(warnings);
  } finally {
    warn.mockRestore();
    await rm(root, {recursive: true, force: true});
  }
}

function fixture(destination: string, failAt: string, secondary: string[] = []) {
  const primary = new Error(`Failure at ${failAt}`);
  const events: string[] = [];
  const visit = (step: string) => {
    events.push(step);
    if (step === failAt) throw primary;
    if (secondary.includes(step)) throw new Error(`Secondary ${step}`);
  };
  // The doubles expose only the operations used before the observer starts.
  const page = z
    .custom<Page>((value) => value instanceof Object && 'evaluateHandle' in value)
    .parse({
      waitForTimeout: async () => visit('settle'),
      evaluate: async () => {
        visit('read');
        return 100;
      },
      evaluateHandle: async () => ({evaluate: async () => [], dispose: async () => {}}),
      screenshot: async ({path: file}: {path: string}) => {
        visit('screenshot');
        await writeFile(file, 'picture');
      }
    });
  const app = z
    .custom<ElectronApplication>((value) => value instanceof Object && 'firstWindow' in value)
    .parse({
      firstWindow: async () => {
        visit('first-window');
        return page;
      },
      close: async () => visit('close')
    });
  const options = poolOptions([destination, 'packaged', 'hyper', 'dom', '6.0']);
  const ports: RunProbePorts = {
    ...poolLaunch(options),
    createProfile: async () => {
      visit('profile');
      return {
        env: {},
        tempHome: 'home',
        velocettyConfigDir: 'config',
        hyperConfigDir: 'legacy',
        seedFile: async () => {
          visit('seed');
          return 'config';
        },
        cleanup: async () => visit('cleanup')
      };
    },
    launch: async () => {
      visit('launch');
      return app;
    },
    waitForRendererReady: async () => visit('ready'),
    installProbe: async () => {
      visit('install');
      return async () => visit('uninstall');
    },
    identifyBuild: async () => {
      visit('identity');
      return {
        packaged: true,
        artifact: {kind: 'app.asar', path: 'test', sha256: 'a'.repeat(64)},
        xterm: {generation: '6.0', capabilities: {hasInput: true, hasSynchronizedOutputMode: true}}
      };
    },
    detectRenderer: async () => {
      visit('renderer');
      return 'dom';
    }
  };
  const run = (overrides: Partial<RunProbePorts> = {}) =>
    runProbe(options, async () => visit('work'), {...ports, ...overrides});
  return {primary, events, run};
}

async function report(directory: string) {
  return JSON.parse(await readFile(path.join(directory, 'failure.json'), 'utf8'));
}

for (const step of ['profile', 'seed', 'launch', 'first-window']) {
  test.serial(`${step} failure records why no observation is possible`, () =>
    withRun(async (directory) => {
      const {run, primary, events} = fixture(directory, step);
      await expect(run()).rejects.toBe(primary);
      expect(await readdir(directory)).toEqual(['failure.json']);
      expect(await report(directory)).toMatchObject({
        stage: 'startup',
        step,
        error: String(primary),
        expectedRenderer: 'dom',
        expectedRevision: '6.0',
        observed: null,
        observationError: 'No Electron page available',
        checkpoints: []
      });
      expect(events).not.toContain('work');
    })
  );
}

for (const step of ['ready', 'install', 'settle', 'identity', 'renderer']) {
  test.serial(`${step} failure captures the available page before teardown`, () =>
    withRun(async (directory) => {
      const {run, primary, events} = fixture(directory, step);
      await expect(run()).rejects.toBe(primary);
      expect(await report(directory)).toMatchObject({stage: 'startup', step, error: String(primary), observed: []});
      expect(await readFile(path.join(directory, 'failure.png'), 'utf8')).toBe('picture');
      const teardown = ['ready', 'install'].includes(step) ? ['close', 'cleanup'] : ['uninstall', 'close', 'cleanup'];
      expect(events.slice(events.indexOf('read'))).toEqual(['read', 'screenshot', ...teardown]);
    })
  );
}

test.serial('a disconnected page still preserves the readiness failure in JSON', () =>
  withRun(async (directory) => {
    const {run, primary, events} = fixture(directory, 'ready', ['read', 'screenshot', 'close', 'cleanup']);
    await expect(run()).rejects.toBe(primary);
    expect(await report(directory)).toMatchObject({
      error: String(primary),
      observed: null,
      observationError: 'Error: Secondary read'
    });
    expect(events.slice(-4)).toEqual(['read', 'screenshot', 'close', 'cleanup']);
  }, 2)
);

test.serial('failure to write evidence and release every resource cannot obscure the startup error', () =>
  withRun(async (directory) => {
    const {run, primary, events} = fixture(directory, 'settle', ['uninstall', 'close', 'cleanup']);
    const startupFailure = async () => {
      events.push('report');
      throw new Error('disk full');
    };
    await expect(run({startupFailure})).rejects.toBe(primary);
    expect(events.slice(-4)).toEqual(['report', 'uninstall', 'close', 'cleanup']);
  }, 4)
);

for (const step of ['work', 'uninstall']) {
  test.serial(`${step} errors stay distinct from startup and cleanup still completes`, () =>
    withRun(async (directory) => {
      const {run, primary, events} = fixture(directory, step, ['close', 'cleanup']);
      await expect(run()).rejects.toBe(primary);
      expect(events.slice(-4)).toEqual(['work', 'uninstall', 'close', 'cleanup']);
      expect(await readdir(directory)).toEqual([]);
    }, 2)
  );
}

test.serial('a reused destination cannot overwrite a previous failure', () =>
  withRun(async (directory) => {
    await mkdir(directory);
    const saved = path.join(directory, 'failure.json');
    await writeFile(saved, 'earlier failure');
    const {run, events} = fixture(directory, 'profile');
    await expect(run()).rejects.toThrow('EEXIST');
    expect(events).toEqual([]);
    expect(await readFile(saved, 'utf8')).toBe('earlier failure');
  })
);
