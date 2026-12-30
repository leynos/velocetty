/** @file Pins the startup order that configuration initialization depends on. */
import {expect, mock, test} from 'bun:test';
import {realpathSync} from 'node:fs';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {importFresh} from '../testUtils/import-fresh';
import {registerModuleMock} from '../testUtils/mock-module';

const appRequire = createRequire(fileURLToPath(new URL('../../app/updater.ts', import.meta.url)));
const electronPath = realpathSync(appRequire.resolve('electron'));
let startApplicationInstance = 0;

/**
 * Reads a source file relative to the repository root.
 *
 * The ordering contract is expressed in the entry point's own text, so the
 * test inspects the shipped source rather than a reimplementation of it.
 *
 * @param workspaceRelativePath - The path from the repository root.
 * @returns The file's contents.
 */
const readSource = async (workspaceRelativePath: string) =>
  await fs.readFile(path.join(process.cwd(), workspaceRelativePath), 'utf8');

/** Returns the index of `needle`, failing the test when it is absent. */
const indexOfOrThrow = (source: string, needle: string): number => {
  const index = source.indexOf(needle);
  if (index === -1) {
    throw new Error(`Expected the source to contain ${JSON.stringify(needle)}.`);
  }
  return index;
};

test('the start-up sequence initializes the configuration before loading the app', async () => {
  // Two modules read the configuration while their own module body runs:
  // `app/plugins.ts` resolves the plugin and local-plugin lists, and
  // `app/session.ts` reads `useConpty`. Node evaluates a required module as
  // soon as it is required, so `config.setup()` has to happen above the import
  // of `./start.js`. It cannot live inside `./start.js` instead, because every
  // statement in that file runs after its own imports have been evaluated. Both
  // entry points run this sequence, so the ordering is pinned where it lives.
  const startupSource = await readSource('app/startup.mts');
  const setupIndex = indexOfOrThrow(
    startupSource,
    'config.setup({markerSink, writeState: configWriteState, fileSystem});'
  );
  const startImportIndex = indexOfOrThrow(startupSource, "await import('./start.js')");

  expect(setupIndex).toBeLessThan(startImportIndex);
});

test('both entry points start the application through the shared sequence', async () => {
  // The shipped entry point and the lane's entry point must run the same
  // start-up, so a change to one cannot leave the other behind.
  for (const entryPath of ['app/index.mts', 'app/e2e-entry.mts']) {
    const entrySource = await readSource(entryPath);
    expect(entrySource).toContain("from './startup.mjs'");
    expect(entrySource).toContain('startApplication');
    expect(entrySource).toContain('shouldEnableDisplayDiagnostics(');
    expect(entrySource).toContain('process.platform');
    expect(entrySource).toContain('process.env.VELOCETTY_DISPLAY_DIAGNOSTICS');
    expect(entrySource).toContain('displayDiagnostics');
  }
});

test('the shipped entry point selects a sink but arms no lane instrumentation', async () => {
  // The packaged build is what the end-to-end lane launches, so the shipped
  // entry point must choose a marker sink from the lane flag: leaving it silent
  // made the packaged smoke test wait for a marker that could never arrive. The
  // shortcut probe and the request file stay out of it.
  const shippedSource = await readSource('app/index.mts');
  expect(shippedSource).not.toContain('e2e-shortcut-probe');
  expect(shippedSource).not.toContain('VELOCETTY_E2E_PRESS_FILE');
  expect(shippedSource).toContain('createMarkerSink');
  expect(shippedSource).toContain("process.env.RUN_E2E === '1'");
  expect(shippedSource).toContain('startApplication({markerSink, displayDiagnostics})');

  const laneSource = await readSource('app/e2e-entry.mts');
  expect(laneSource).toContain('createMarkerSink');
  expect(laneSource).toContain('startShortcutProbe');
  expect(laneSource).toContain('VELOCETTY_E2E_PRESS_FILE');
  expect(laneSource).toContain('markerSink,');
});

test('the plugin loader exists before the module-level plugin load runs', async () => {
  // `app/plugins.ts` loads the configured plugins while its own module body is
  // still being evaluated. `requirePlugins` is a hoisted function declaration,
  // so a `const` loader declared below that call site is in its temporal dead
  // zone and the whole start-up fails with a `ReferenceError`. No unit test can
  // see that: none of them evaluate this module, because loading it patches
  // `Module._load`. Pinning the order in the source is the cheap guard.
  const pluginSource = await readSource('app/plugins.ts');
  const loaderIndex = indexOfOrThrow(pluginSource, 'const loadPlugins = createPluginLoader');
  const initialLoadIndex = indexOfOrThrow(pluginSource, 'let modules = requirePlugins();');

  expect(loaderIndex).toBeLessThan(initialLoadIndex);
});

test('the entry point answers every informational argument the same way', async () => {
  // These arguments must short-circuit before `config.setup()` and before
  // `./start.js`. If one ever fell through to the startup path it would launch a
  // window instead of printing diagnostics, so the list is pinned as a whole.
  const entrySource = await readSource('app/index.mts');

  expect(entrySource).toContain("const informationalArguments = ['--help', '-v', '--version'];");
  expect(entrySource).toContain('informationalArguments.includes(requestedArgument)');
  expect(entrySource).toContain('app.quit();');
});

test('the informational branch reports the version, the argument contract and the resolved paths', async () => {
  // These lines are the entire user-visible output of `--help`. Losing one
  // is silent at runtime: the process still exits 0 with partial guidance.
  const entrySource = await readSource('app/index.mts');

  // Matched as patterns rather than as templates: these are the literal
  // interpolations the entry point prints, and evaluating them here would test
  // this file's own variables instead.
  expect(entrySource).toMatch(/Hyper version \$\{packageMetadata\.version\}/);
  expect(entrySource).toContain('Hyper does not accept any command line arguments.');
  expect(entrySource).toMatch(/Hyper configuration file located at: \$\{cfgPath\}/);
  expect(entrySource).toMatch(/Hyper keybindings file located at: \$\{keybindingsPath\}/);
  expect(entrySource).toMatch(/Hyper configuration tree in use: \$\{configTree\}/);
});

test('a startup failure is reported and turns into a failing exit code', async () => {
  // The catch block is the only thing standing between a broken `config.setup()`
  // and an Electron process that exits 0 with no window, so both halves of the
  // contract are pinned: the diagnostic and the non-zero status. Both entry
  // points run it through the shared start-up sequence.
  const startupSource = await readSource('app/startup.mts');
  const catchIndex = indexOfOrThrow(startupSource, '} catch (error) {');
  const catchBlock = startupSource.slice(catchIndex);

  // The bounded description, not the raw error: a message may quote a path.
  // The fixed stage and category let support tell a start-up failure apart from
  // the same error reported elsewhere.
  expect(catchBlock).toContain("console.error('Failed to start Hyper.', {");
  expect(catchBlock).toContain('...describeError(error),');
  expect(catchBlock).toContain("category: 'thrown',");
  expect(catchBlock).toContain("operation: 'startup'");
  expect(catchBlock).not.toContain('console.error(error)');
  expect(catchBlock).toContain('process.exitCode = 1;');
  expect(catchBlock).toContain('app.quit();');
});

test('the app module does not re-run configuration setup below its imports', async () => {
  // Re-adding the call here would silently reintroduce the ordering fault: the
  // import block at the top of `app/start.ts` reaches `./plugins` and
  // `./ui/window`, which evaluate before any statement in the file. The check
  // matches the call as a statement, so prose that merely names it still reads
  // naturally in the file's comments.
  const startSource = await readSource('app/start.ts');

  expect(startSource).not.toMatch(/^\s*config\.setup\(\);/m);
});

/** Imports startup with its Electron and launch collaborators stubbed. */
const loadStartupHarness = async () => {
  mock.restore();
  const observeFirstDisplay = mock(() => {});
  const setup = mock(() => {});
  const startMainProcess = mock(() => {});
  const quit = mock(() => {});
  const electronMock = () => ({app: {quit}});
  const diagnosticsModule = () => ({observeFirstDisplay});

  registerModuleMock('electron', electronMock);
  registerModuleMock(electronPath, electronMock);
  registerModuleMock('../../app/config.js', () => ({setup}));
  registerModuleMock('../../app/start.js', () => ({startMainProcess}));
  registerModuleMock('../../app/utils/display-diagnostics.js', diagnosticsModule);

  startApplicationInstance += 1;
  const startup = await importFresh<typeof import('../../app/startup.mts')>(
    '../../app/startup.mts',
    `startup_display_gate_${startApplicationInstance}`
  );

  return {observeFirstDisplay, startup};
};

test.serial('the pure display diagnostic policy accepts only opted-in Linux', async () => {
  const {startup} = await loadStartupHarness();
  const cases = [
    {platform: 'linux', setting: '1', expected: true},
    {platform: 'linux', setting: '0', expected: false},
    {platform: 'linux', setting: undefined, expected: false},
    {platform: 'win32', setting: '1', expected: false},
    {platform: 'darwin', setting: '1', expected: false}
  ] as const;

  try {
    for (const {platform, setting, expected} of cases) {
      expect(startup.shouldEnableDisplayDiagnostics(platform, setting)).toBe(expected);
    }
  } finally {
    mock.restore();
  }
});

test.serial('startApplication honours the supplied display flag and imports the observer lazily', async () => {
  const {observeFirstDisplay, startup} = await loadStartupHarness();

  try {
    await startup.startApplication({displayDiagnostics: false});
    expect(observeFirstDisplay).not.toHaveBeenCalled();

    await startup.startApplication({displayDiagnostics: true});
    expect(observeFirstDisplay).toHaveBeenCalledTimes(1);

    const startupSource = await readSource('app/startup.mts');
    const gateIndex = indexOfOrThrow(startupSource, 'if (displayDiagnostics) {');
    const dynamicImportIndex = indexOfOrThrow(startupSource, "await import('./utils/display-diagnostics.js')");
    expect(dynamicImportIndex).toBeGreaterThan(gateIndex);
  } finally {
    mock.restore();
  }
});

function setDiagnostics(value: string | undefined) {
  if (value === undefined) delete process.env.VELOCETTY_DISPLAY_DIAGNOSTICS;
  else process.env.VELOCETTY_DISPLAY_DIAGNOSTICS = value;
}

for (const entry of ['index', 'e2e-entry']) {
  test.serial(`${entry} forwards only an explicit Linux diagnostics opt-in to startup`, async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!original) throw new Error('Missing process platform');
    const previous = process.env.VELOCETTY_DISPLAY_DIAGNOSTICS;
    const {observeFirstDisplay, startup} = await loadStartupHarness();
    try {
      const start = mock(startup.startApplication);
      registerModuleMock('../../app/startup.mjs', () => ({...startup, startApplication: start}));
      registerModuleMock('../../app/config/paths.js', () => ({cfgPath: '', configTree: '', keybindingsPath: ''}));
      registerModuleMock('../../app/config/e2e-shortcut-probe.js', () => ({startShortcutProbe: () => {}}));
      registerModuleMock('../../app/config/e2e-shortcut-probe-ports.js', () => ({
        createShortcutProbePorts: () => ({})
      }));
      for (const [platform, setting, enabled] of [
        ['linux', undefined, false],
        ['linux', '0', false],
        ['win32', '1', false],
        ['linux', '1', true]
      ] as const) {
        Object.defineProperty(process, 'platform', {...original, value: platform});
        setDiagnostics(setting);
        start.mockClear();
        observeFirstDisplay.mockClear();
        await importFresh(`../../app/${entry}.mts`, `diagnostics_${entry}_${platform}_${setting}`);
        expect(start).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalledWith(expect.objectContaining({displayDiagnostics: enabled}));
        expect(observeFirstDisplay).toHaveBeenCalledTimes(enabled ? 1 : 0);
      }
    } finally {
      Object.defineProperty(process, 'platform', original);
      setDiagnostics(previous);
      mock.restore();
    }
  });
}
