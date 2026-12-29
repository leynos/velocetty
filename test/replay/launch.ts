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

export type StartupFailure = {page: Page; error: unknown; build?: BuildIdentity; actual?: Renderer};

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

async function identifyStartup(request: Parameters<BuildIdentityReader>[0], renderer: Renderer, ports: RunProbePorts) {
  const {page} = request;
  let build: BuildIdentity | undefined;
  let actual: Renderer | undefined;
  try {
    build = await ports.identifyBuild(request);
    actual = await ports.detectRenderer(page);
    requireRendererMatch(renderer, actual, `Unexpected renderer ${actual}`);
    return {build, actual};
  } catch (error) {
    await ports.startupFailure?.({page, error, build, actual});
    throw error;
  }
}

/** Example: runProbe(options, work, filmstripLaunch) cleans up even when identification fails. */
export async function runProbe(options: ProbeArguments, work: (probe: Probe) => Promise<void>, ports: RunProbePorts) {
  const {destination, entry, binary, renderer} = options;
  await ports.mkdir(destination);
  const profile = await ports.createProfile();
  try {
    await ports.seedProfile(profile, renderer);
    const app = await ports.launch({
      executablePath: binary,
      args: ['--no-sandbox', '--use-angle=swiftshader', ...(entry === 'packaged' ? [] : [entry])],
      env: {...profile.env, RUN_E2E: '1'}
    });
    try {
      const page = await app.firstWindow({timeout: 90_000});
      await ports.waitForRendererReady(page, 45_000);
      const uninstall = await ports.installProbe(page);
      try {
        await page.waitForTimeout(1500);
        const {build, actual} = await identifyStartup(
          {app, page, entry, expectedGeneration: options.revision},
          renderer,
          ports
        );
        await work({page, app, destination, actual, revision: build.xterm.generation, rounds: options.rounds, build});
      } finally {
        await uninstall();
      }
    } finally {
      await app.close();
    }
  } finally {
    await profile.cleanup();
  }
}
