/** @file Own Electron startup, version detection and disposal for one scrolling-region run. */
import path from 'node:path';
import type {_electron} from 'playwright';
import type {createIsolatedE2EEnvironment} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import type {ReportOptions, runReport} from './report';
import type {BuildIdentity} from './evidence';

type Profile = Pick<
  Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>,
  'seedFile' | 'velocettyConfigDir' | 'tempHome' | 'env' | 'cleanup'
>;
type LaunchPorts<P> = Readonly<{
  createEnvironment: () => Promise<Profile>;
  launch: (
    options: Parameters<typeof _electron.launch>[0]
  ) => Promise<{firstWindow: () => Promise<P>; close: () => Promise<void>}>;
  ready: (page: P, timeout: number) => Promise<void>;
  backend: (page: P) => Promise<RegionRun['requestedRenderer']>;
  readVersion: (root: string, manifest: string) => Promise<string>;
  exists: (name: string) => Promise<boolean>;
  install: (page: P) => Promise<() => Promise<void>>;
  report: (page: P, home: string, options: ReportOptions) => ReturnType<typeof runReport>;
}>;

/** Example: count populated DOM rows only when there is no live WebGL context. */
export async function rendererBackend(
  contexts: () => Promise<number>,
  rows: () => Promise<number>
): Promise<RegionRun['requestedRenderer']> {
  if ((await contexts()) > 0) return 'webgl';
  return (await rows()) > 0 ? 'dom' : 'canvas';
}

async function xtermVersionPath(buildRoot: string, fileExists: (name: string) => Promise<boolean>) {
  const scoped = 'node_modules/@xterm/xterm/package.json';
  return (await fileExists(path.join(buildRoot, scoped))) ? scoped : 'node_modules/xterm/package.json';
}

export type RegionRun = Readonly<{
  destination: string;
  buildRoot: string;
  requestedRenderer: 'webgl' | 'canvas' | 'dom';
  isStress: boolean;
  gpuFlags: readonly string[];
}>;

async function seedProfile(profile: Profile, requestedRenderer: RegionRun['requestedRenderer']) {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc'],
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14,
        cursorBlink: false,
        webGLRenderer: requestedRenderer === 'webgl',
        webGLRendererMaxContexts: 1
      },
      plugins: [],
      localPlugins: []
    })
  });
}

/** Example: the CLI passes a fresh evidence directory and a prebuilt, read-only application root. */
export async function runScrollingRegion<P>(
  {destination, buildRoot, requestedRenderer, isStress, gpuFlags}: RegionRun,
  ports: LaunchPorts<P>
) {
  const profile = await ports.createEnvironment();
  let app: Awaited<ReturnType<typeof ports.launch>> | undefined;
  try {
    await seedProfile(profile, requestedRenderer);
    app = await ports.launch({
      executablePath: path.join(buildRoot, 'node_modules/electron/dist/electron'),
      cwd: buildRoot,
      args: [
        '--no-sandbox',
        '--force-device-scale-factor=1',
        ...gpuFlags,
        path.join(buildRoot, 'dist/app/e2e-entry.mjs')
      ],
      env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'}
    });
    const page = await app.firstWindow();
    await ports.ready(page, 45_000);
    await waitForCondition(
      async () => (await ports.backend(page)) === requestedRenderer,
      10_000,
      `Renderer did not become ${requestedRenderer}`
    );
    const backend = await ports.backend(page);
    if (backend !== requestedRenderer) throw new Error(`Requested ${requestedRenderer}, actual backend ${backend}`);
    const versionPath = await xtermVersionPath(buildRoot, ports.exists);
    const build: BuildIdentity = {
      buildRoot,
      requestedRenderer,
      backend,
      xterm: await ports.readVersion(buildRoot, versionPath),
      electron: await ports.readVersion(buildRoot, 'node_modules/electron/package.json')
    };
    const uninstall = await ports.install(page);
    try {
      return await ports.report(page, profile.tempHome, {build, destination, isStress});
    } finally {
      await uninstall();
    }
  } finally {
    try {
      await app?.close();
    } finally {
      await profile.cleanup();
    }
  }
}
