/** @file Run against the matching executable and built Electron entry for each revision. */
import {mkdir} from 'node:fs/promises';
import type {Page, ElectronApplication} from 'playwright';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {liveContexts} from './contexts';
import {installProbe} from './probe';
type Probe = {page: Page; app: ElectronApplication; destination: string; actual: string};

/** Example: runProbe captures a single isolated application with the requested renderer. */
export async function runProbe(work: (probe: Probe) => Promise<void>) {
  const [destination, entry, binary, backend] = process.argv.slice(2);
  if (![destination, entry, binary].every(Boolean)) throw new Error('Expected destination, entry and Electron');
  if (!['webgl', 'canvas', 'dom'].includes(backend)) throw new Error('Specify a renderer');
  await mkdir(destination);
  const profile = await createIsolatedE2EEnvironment();
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc', '-c', 'exec sleep 900'],
        webGLRendererMaxContexts: 1,
        webGLRenderer: backend === 'webgl',
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14
      },
      plugins: [],
      localPlugins: []
    })
  });
  const app = await _electron.launch({
    executablePath: binary,
    args: ['--no-sandbox', '--use-angle=swiftshader', ...(entry === 'packaged' ? [] : [entry])],
    env: {...profile.env, RUN_E2E: '1'}
  });
  try {
    const page = await app.firstWindow({timeout: 90_000});
    await waitForRendererReady(page, 45_000);
    await installProbe(page);
    await page.waitForTimeout(1500);
    const actual = await detect(page);
    if (actual !== backend) throw new Error(`Unexpected renderer ${actual}`);
    await work({page, app, destination, actual});
  } finally {
    await app.close();
    await profile.cleanup();
  }
}

/** Example: detect(page) identifies the active renderer again after a tab restore. */
export async function detect(page: Page) {
  const contexts = await liveContexts(page, 'active');
  if (contexts) return 'webgl';
  const rows = await page.locator('.term_active .xterm-rows').count();
  return rows ? 'dom' : 'canvas';
}
