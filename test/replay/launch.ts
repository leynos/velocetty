/** @file Run against the matching executable and built Electron entry for each revision. */
import {mkdir} from 'node:fs/promises';
import type {Page, ElectronApplication} from 'playwright';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {liveContexts} from './contexts';
import {installProbe} from './probe';
type Probe = {page: Page; app: ElectronApplication; destination: string; actual: string};
type Options = {
  destination: string;
  entry: string;
  binary: string;
  backend: string;
  cap: number;
  disableGPU: boolean;
  preservePTY: boolean;
};

function validateArguments({destination, entry, binary, backend, cap}: Options) {
  if (![destination, entry, binary].every(Boolean)) throw new Error('Expected destination, entry and Electron');
  if (!['webgl', 'canvas', 'dom'].includes(backend)) throw new Error('Specify a renderer');
  if (!Number.isInteger(cap) || cap < 1) throw new Error('Expected a positive context cap');
}

function optionsFromArguments(): Options {
  const [destination, entry, binary, backend] = process.argv.slice(2);
  const cap = Number(process.argv.find((argument) => argument.startsWith('--cap='))?.slice(6) ?? '1');
  const options = {
    destination,
    entry,
    binary,
    backend,
    cap,
    disableGPU: process.argv.includes('--disable-gpu'),
    preservePTY: process.argv.includes('--preserve-pty')
  };
  validateArguments(options);
  return options;
}

function configuredShellArgs(preservePTY: boolean) {
  if (!preservePTY) return ['--noprofile', '--norc', '-c', 'exec sleep 900'];
  return [
    '--noprofile',
    '--norc',
    '-c',
    String.raw`for n in 1 2 3; do printf "P%s-%s\n" "$$" "$n"; done; exec sleep 900`
  ];
}

function configuredElectronArgs({disableGPU, entry}: Options) {
  const graphics = disableGPU
    ? ['--disable-gpu', '--disable-software-rasterizer', '--disable-3d-apis', '--disable-webgl', '--disable-webgl2']
    : ['--use-angle=swiftshader'];
  return ['--no-sandbox', ...graphics, entry];
}

function configuredProfile({backend, cap, disableGPU, preservePTY}: Options) {
  return JSON.stringify({
    config: {
      shell: '/bin/bash',
      shellArgs: configuredShellArgs(preservePTY),
      webGLRendererMaxContexts: cap,
      webGLRenderer: backend === 'webgl' || disableGPU,
      fontFamily: 'DejaVu Sans Mono',
      fontSize: 14
    },
    plugins: [],
    localPlugins: []
  });
}

/** Example: runProbe captures a single isolated application with the requested renderer. */
export async function runProbe(work: (probe: Probe) => Promise<void>) {
  const options = optionsFromArguments();
  const {destination, binary, backend, preservePTY} = options;
  await mkdir(destination, {recursive: true});
  const profile = await createIsolatedE2EEnvironment();
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: configuredProfile(options)
  });
  const app = await _electron.launch({
    executablePath: binary,
    args: configuredElectronArgs(options),
    env: {...profile.env, RUN_E2E: '1'}
  });
  try {
    const page = await app.firstWindow({timeout: 90_000});
    page.on('pageerror', (error) => console.error('Renderer error:', error));
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('Renderer console:', message.text());
    });
    await waitForRendererReady(page, 45_000);
    if (!preservePTY) await installProbe(page);
    await page.waitForTimeout(1500);
    const actual = await detect(page);
    if (actual !== backend) throw new Error('Unexpected renderer ' + actual);
    await work({page, app, destination, actual});
  } finally {
    await app.close();
    await profile.cleanup();
  }
}

async function detect(page: Page) {
  const contexts = await liveContexts(page);
  if (contexts) return 'webgl';
  const rows = await page.locator('.xterm-rows').count();
  return rows ? 'dom' : 'canvas';
}
