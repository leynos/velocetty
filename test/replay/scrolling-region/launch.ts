/** @file Own Electron startup, version detection and disposal for one scrolling-region run. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {liveContexts} from '../contexts';
import {installProbe} from '../probe';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {fileChannel, fileExists} from './channel';
import {geometry} from './oracle';
import {runReport} from './report';
import type {BuildIdentity} from './evidence';

async function rendererBackend(page: Page): Promise<'webgl' | 'canvas' | 'dom'> {
  if ((await liveContexts(page)) > 0) return 'webgl';
  return (await page.locator('.term_active .xterm-rows').count()) > 0 ? 'dom' : 'canvas';
}

async function dependencyVersion(buildRoot: string, packagePath: string) {
  const contents = await readFile(path.join(buildRoot, packagePath), 'utf8');
  // SAFETY: These paths name installed package manifests, each of which has a version string.
  const metadata = JSON.parse(contents) as {version: string};
  return metadata.version;
}

async function xtermVersionPath(buildRoot: string) {
  const scoped = 'node_modules/@xterm/xterm/package.json';
  return (await fileExists(path.join(buildRoot, scoped))) ? scoped : 'node_modules/xterm/package.json';
}

type RegionRun = Readonly<{
  destination: string;
  buildRoot: string;
  requestedRenderer: 'webgl' | 'canvas' | 'dom';
  isStress: boolean;
  gpuFlags: readonly string[];
}>;

async function seedProfile(
  profile: Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>,
  requestedRenderer: RegionRun['requestedRenderer']
) {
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
export async function runScrollingRegion({destination, buildRoot, requestedRenderer, isStress, gpuFlags}: RegionRun) {
  const profile = await createIsolatedE2EEnvironment();
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    await seedProfile(profile, requestedRenderer);
    app = await _electron.launch({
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
    await waitForRendererReady(page, 45_000);
    await waitForCondition(
      async () => (await rendererBackend(page)) === requestedRenderer,
      10_000,
      `Renderer did not become ${requestedRenderer}`
    );
    const backend = await rendererBackend(page);
    if (backend !== requestedRenderer) throw new Error(`Requested ${requestedRenderer}, actual backend ${backend}`);
    const versionPath = await xtermVersionPath(buildRoot);
    const build: BuildIdentity = {
      buildRoot,
      requestedRenderer,
      backend,
      xterm: await dependencyVersion(buildRoot, versionPath),
      electron: await dependencyVersion(buildRoot, 'node_modules/electron/package.json')
    };
    const uninstall = await installProbe(page, geometry);
    try {
      return await runReport({page, channel: fileChannel(profile.tempHome), build, destination, isStress});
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
