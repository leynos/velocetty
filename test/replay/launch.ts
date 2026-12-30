/**
 * @file Orchestrate one revision-matched Electron filmstrip probe.
 * Argument parsing and build identity live in dedicated modules; this module
 * owns profile setup, renderer readiness, probe installation and cleanup.
 */
import {mkdir} from 'node:fs/promises';
import type {Page} from 'playwright';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {detectRenderer} from './filmstrip-queries';
import {requireRendererMatch, type Renderer} from './filmstrip';
import {
  createBuildIdentityReader,
  digestArtifact,
  type BuildIdentity,
  type BuildIdentityReader
} from './filmstrip-build-identity';
import type {ProbeArguments} from './filmstrip-arguments';
import {installProbe} from './probe';
import {afterFailure} from './replay-profile';

export {parseProbeArguments} from './filmstrip-arguments';
export type {ProbeArguments} from './filmstrip-arguments';
export {
  artifactPathFor,
  identifyBuild,
  requireMatchingRevision,
  revisionFromCapabilities
} from './filmstrip-build-identity';
export type {RuntimeCapabilities} from './filmstrip-build-identity';

export type Probe = Pick<ProbeArguments, 'destination' | 'revision' | 'rounds'> & {
  page: Page;
  app: Awaited<ReturnType<typeof _electron.launch>>;
  actual: Renderer;
  build: BuildIdentity;
};

type StartupState = {
  step: 'profile' | 'seed' | 'launch' | 'first-window' | 'ready' | 'install' | 'settle' | 'identity' | 'renderer';
  page?: Page;
  build?: BuildIdentity;
  actual?: Renderer;
};
export type StartupFailure = StartupState & {error: unknown};
type Cleanup = Parameters<typeof afterFailure>;

type FilmstripProfile = Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>;
export type RunProbePorts = Readonly<{
  createProfile: typeof createIsolatedE2EEnvironment;
  mkdir: typeof mkdir;
  seedProfile: (profile: FilmstripProfile, renderer: Renderer) => Promise<void>;
  launch: typeof _electron.launch;
  identifyBuild: BuildIdentityReader;
  waitForRendererReady: typeof waitForRendererReady;
  installProbe: typeof installProbe;
  detectRenderer: (page: Page) => Promise<Renderer>;
  startupFailure?: (failure: StartupFailure) => Promise<void>;
}>;

async function seedProfile(profile: FilmstripProfile, renderer: Renderer) {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc', '-c', 'exec sleep 900'],
        webGLRendererMaxContexts: 1,
        webGLRenderer: renderer === 'webgl',
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14
      },
      plugins: [],
      localPlugins: []
    })
  });
}

export const filmstripLaunch = {
  createProfile: createIsolatedE2EEnvironment,
  mkdir,
  seedProfile,
  launch: _electron.launch.bind(_electron),
  identifyBuild: createBuildIdentityReader(digestArtifact),
  waitForRendererReady,
  installProbe,
  detectRenderer
} satisfies RunProbePorts;

async function startProbe(options: ProbeArguments, ports: RunProbePorts, cleanup: Cleanup[]): Promise<Probe> {
  const {destination, entry, binary, renderer, rounds} = options;
  const state: StartupState = {step: 'profile'};
  try {
    const profile = await ports.createProfile();
    cleanup.push(['remove profile', () => profile.cleanup()]);
    state.step = 'seed';
    await ports.seedProfile(profile, renderer);
    state.step = 'launch';
    const app = await ports.launch({
      executablePath: binary,
      args: ['--no-sandbox', '--use-angle=swiftshader', ...(entry === 'packaged' ? [] : [entry])],
      env: {...profile.env, RUN_E2E: '1'}
    });
    cleanup.push(['close Electron', () => app.close()]);
    state.step = 'first-window';
    const page = await app.firstWindow({timeout: 90_000});
    state.page = page;
    state.step = 'ready';
    await ports.waitForRendererReady(page, 45_000);
    state.step = 'install';
    cleanup.push(['uninstall probe', await ports.installProbe(page)]);
    state.step = 'settle';
    await page.waitForTimeout(1500);
    state.step = 'identity';
    const build = await ports.identifyBuild({app, page, entry, expectedGeneration: options.revision});
    state.build = build;
    state.step = 'renderer';
    const actual = await ports.detectRenderer(page);
    state.actual = actual;
    requireRendererMatch(renderer, actual, `Unexpected renderer ${actual}`);
    return {page, app, destination, actual, revision: build.xterm.generation, rounds, build};
  } catch (error) {
    const save = ports.startupFailure;
    if (save) await afterFailure('write report', () => save({...state, error}));
    throw error;
  }
}

/** Example: runProbe(options, work, filmstripLaunch) cleans up even when identification fails. */
export async function runProbe(options: ProbeArguments, work: (probe: Probe) => Promise<void>, ports: RunProbePorts) {
  // Never write failure evidence into an existing run if directory creation fails.
  await ports.mkdir(options.destination);
  const cleanup: Cleanup[] = [];
  try {
    const probe = await startProbe(options, ports, cleanup);
    await work(probe);
    // Remove each action before attempting it. A failure leaves only the
    // remaining resources to release, preserving the first cleanup error.
    while (cleanup.length > 0) {
      const action = cleanup.pop();
      if (action) await action[1]();
    }
  } catch (error) {
    for (const action of cleanup.toReversed()) await afterFailure(...action);
    throw error;
  }
}
