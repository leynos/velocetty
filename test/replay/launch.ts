/** @file Run against the matching executable and built Electron entry for each revision. */
import {mkdir} from 'node:fs/promises';
import type {Page, ElectronApplication} from 'playwright';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {liveContexts} from './contexts';
import {installProbe} from './probe';

const renderers = ['webgl', 'canvas', 'dom'] as const;
const revisions = ['5.3', '5.5', '6.0'] as const;
type Renderer = (typeof renderers)[number];
type Revision = (typeof revisions)[number];
type ProbeArguments = Readonly<{
  destination: string;
  entry: string;
  binary: string;
  renderer: Renderer;
  revision: Revision;
  rounds: number;
}>;
type Probe = Pick<ProbeArguments, 'destination' | 'revision' | 'rounds'> & {
  page: Page;
  app: ElectronApplication;
  actual: Renderer;
};

function requiredArgument(value: string | undefined, message: string): string {
  if (value) return value;
  throw new Error(message);
}

function supportedValue<T extends string>(value: string | undefined, choices: readonly T[], message: string): T {
  const match = choices.find((choice) => choice === value);
  if (match !== undefined) return match;
  throw new Error(message);
}

function parseRounds(flags: readonly string[]): number {
  if (flags.length === 0) return 1;
  if (flags.length !== 1) throw new Error('Unexpected probe option');
  if (flags[0] !== '--stress') throw new Error('Unexpected probe option');
  return 10;
}

/** Example: parseProbeArguments(['out', 'packaged', 'app', 'dom', '6.0']).rounds is 1. */
export function parseProbeArguments(args: readonly string[]): ProbeArguments {
  const destination = requiredArgument(args[0], 'Expected destination, entry and Electron');
  const entry = requiredArgument(args[1], 'Expected destination, entry and Electron');
  const binary = requiredArgument(args[2], 'Expected destination, entry and Electron');
  const renderer = supportedValue(args[3], renderers, 'Specify a renderer');
  const requestedRevision = requiredArgument(args[4], 'Missing revision');
  const revision = supportedValue(requestedRevision, revisions, 'Unsupported revision');
  const rounds = parseRounds(args.slice(5));
  return {destination, entry, binary, renderer, revision, rounds};
}

/** Example: runProbe captures a single isolated application with the requested renderer. */
export async function runProbe(work: (probe: Probe) => Promise<void>) {
  const options = parseProbeArguments(process.argv.slice(2));
  const {destination, entry, binary, renderer} = options;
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
        webGLRenderer: renderer === 'webgl',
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
    if (actual !== renderer) throw new Error(`Unexpected renderer ${actual}`);
    await work({page, app, destination, actual, revision: options.revision, rounds: options.rounds});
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
