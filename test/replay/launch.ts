/**
 * @file Validate and launch one revision-matched Electron filmstrip probe.
 * The entry parses CLI arguments, then this adapter creates an isolated
 * profile and verifies the loaded build with probe.ts and filmstrip-queries.ts,
 * which uses contexts.ts. It waits through electron-e2e-helpers.ts before
 * handing a ready window to synchronized.ts.
 */
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import type {Page, ElectronApplication} from 'playwright';
import {_electron} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../e2e/electron-e2e-helpers';
import {detectRenderer} from './filmstrip-queries';
import {requireRendererMatch, type Renderer, type Revision} from './filmstrip';
import {installProbe} from './probe';

const renderers = ['webgl', 'canvas', 'dom'] as const;
const revisions = ['5.3', '5.5', '6.0'] as const;
export type ProbeArguments = Readonly<{
  destination: string;
  entry: string;
  binary: string;
  renderer: Renderer;
  revision: Revision;
  rounds: number;
}>;
export type RuntimeCapabilities = Readonly<{hasInput: boolean; hasSynchronizedOutputMode: boolean}>;
type BuildIdentity = Readonly<{
  packaged: boolean;
  artifact: Readonly<{kind: 'app.asar' | 'renderer/bundle.js'; path: string; sha256: string}>;
  xterm: Readonly<{generation: Revision; capabilities: RuntimeCapabilities}>;
}>;
type Probe = Pick<ProbeArguments, 'destination' | 'revision' | 'rounds'> & {
  page: Page;
  app: ElectronApplication;
  actual: Renderer;
  build: BuildIdentity;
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

/** Example: features with input but no synchronized-output mode identify generation 5.5. */
export function revisionFromCapabilities(capabilities: RuntimeCapabilities): Revision {
  if (capabilities.hasSynchronizedOutputMode) return '6.0';
  return capabilities.hasInput ? '5.5' : '5.3';
}

/** Example: refuse a `5.3` label when runtime features identify xterm.js 6.0. */
export function requireMatchingRevision(expected: Revision, capabilities: RuntimeCapabilities): Revision {
  const observed = revisionFromCapabilities(capabilities);
  if (observed !== expected) {
    throw new Error(`xterm.js generation mismatch: labelled ${expected}, running ${observed}`);
  }
  return observed;
}

/** Example: packaged app roots resolve to app.asar; development roots resolve to renderer/bundle.js. */
export function artifactPathFor(entry: string, appPath: string): string {
  if (entry === 'packaged') {
    if (path.basename(appPath) !== 'app.asar') throw new Error(`Expected packaged app.asar, got ${appPath}`);
    return appPath;
  }
  return path.resolve(appPath, 'renderer', 'bundle.js');
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function identifyBuild(
  app: ElectronApplication,
  page: Page,
  entry: string,
  expectedGeneration: Revision
): Promise<BuildIdentity> {
  const location = await app.evaluate(({app: electron}) => ({
    appPath: electron.getAppPath(),
    packaged: electron.isPackaged
  }));
  const expectedPackaged = entry === 'packaged';
  if (location.packaged !== expectedPackaged) {
    throw new Error(`Expected packaged=${expectedPackaged}, running packaged=${location.packaged}`);
  }
  const artifactPath = artifactPathFor(entry, location.appPath);
  const sha256 = await sha256File(artifactPath);
  const capabilities = await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    return {
      hasInput: Reflect.has(term, 'input'),
      hasSynchronizedOutputMode: Reflect.has(term.modes, 'synchronizedOutputMode')
    };
  });
  const generation = requireMatchingRevision(expectedGeneration, capabilities);
  return {
    packaged: location.packaged,
    artifact: {
      kind: expectedPackaged ? 'app.asar' : 'renderer/bundle.js',
      path: artifactPath,
      sha256
    },
    xterm: {generation, capabilities}
  };
}

/** Example: runProbe captures a single isolated application with the requested renderer. */
export async function runProbe(options: ProbeArguments, work: (probe: Probe) => Promise<void>) {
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
    const build = await identifyBuild(app, page, entry, options.revision);
    const actual = await detectRenderer(page);
    requireRendererMatch(renderer, actual, `Unexpected renderer ${actual}`);
    await work({page, app, destination, actual, revision: build.xterm.generation, rounds: options.rounds, build});
  } finally {
    await app.close();
    await profile.cleanup();
  }
}
