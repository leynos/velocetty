/**
 * @file Exercise browser decorator staging and atomic replacement with real ES modules.
 * Only still-enabled entries may reuse a previous module after a failed import.
 */
import {retainedDecoratorSource} from '../testUtils/retained-decorator';
import {expect, mock, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import paths from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {
  stageDecorators,
  type DecoratorLoadPorts,
  type RendererDecoratorEntry
} from '../../lib/utils/renderer-decorators';
import type {DecoratorPhase} from '../../lib/utils/renderer-diagnostics';
import {registerModuleMock} from '../testUtils/mock-module';

type RendererEntry = Readonly<{name: string; version: string | null; url: string}>;
type PluginNotice = Readonly<{title: string; body: string; details?: Readonly<{error?: unknown}>}>;
type RendererFixtureModule = Readonly<{decorateTerm: () => void}>;

const makeEntry = (root: string, name: string, source?: string): RendererEntry => {
  const file = paths.join(root, `${name}.mjs`);
  if (source !== undefined) writeFileSync(file, source);
  return {name, version: '1.0.0', url: pathToFileURL(file).href};
};

test('reloading an edited renderer entry imports the same path afresh', async () => {
  const root = mkdtempSync(paths.join(tmpdir(), 'renderer-reload-'));
  try {
    const entry = makeEntry(root, 'same-path', 'export default {marker: "before"};');
    const bundle = paths.join(root, 'loader.mjs');
    const result = await build({
      entryPoints: [paths.join(process.cwd(), 'lib/utils/renderer-decorators.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      outfile: bundle,
      alias: {'@shared': paths.join(process.cwd(), 'shared/src')}
    });
    const output = result.outputFiles[0];
    writeFileSync(bundle, output.text);
    const script = `
      import {writeFileSync} from 'node:fs';
      import {pathToFileURL} from 'node:url';
      const {loadDecoratorModule} = await import(pathToFileURL(process.argv[1]).href);
      const file = process.argv[2];
      const entry = {name: 'same-path', version: '1.0.0', url: pathToFileURL(file).href};
      const before = (await loadDecoratorModule(entry)).default.marker;
      writeFileSync(file, 'export default {marker: "after"};');
      const after = (await loadDecoratorModule(entry)).default.marker;
      process.stdout.write(JSON.stringify([before, after]));
    `;
    // Node uses ESM URL cache keys here; Bun's test loader caches the file across query strings.
    const observed = execFileSync('node', ['--input-type=module', '-e', script, bundle, fileURLToPath(entry.url)], {
      encoding: 'utf8'
    });
    expect(JSON.parse(observed)).toEqual(['before', 'after']);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const installPluginMocks = (readEntries: () => RendererEntry[], notices: PluginNotice[]) => {
  registerModuleMock('../../lib/transport/window-bridge', () => ({
    hasBridge: () => true,
    readWindowOrThrow: () => ({entries: readEntries(), deprecated: {}})
  }));
  registerModuleMock('../../lib/utils/config', () => ({getConfig: () => ({}), subscribe: () => () => {}}));
  registerModuleMock('../../lib/utils/notify', () => ({
    default: (title: string, body: string, details?: {error?: unknown}) => notices.push({title, body, details})
  }));
};

const deferred = () => {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return {promise, release: () => resolve?.()};
};

function expectInvalidEntries(notices: PluginNotice[]) {
  expect(notices.map(({body}) => body)).toEqual([
    'Plugin missing failed to load its renderer.mjs. Check Developer Tools for details.',
    'Plugin named renderer.mjs must export a default decorator object. Check Developer Tools for details.',
    'Plugin invalid renderer.mjs must export a default decorator object. Check Developer Tools for details.'
  ]);
  expect(notices[0]?.details?.error).toBeInstanceOf(Error);
}

type DecoratorFixture = Readonly<{root: string; marker: string; startedMarker: string; gateMarker: string}>;

function initialEntries({root, marker}: DecoratorFixture) {
  const hook = `export default {
    decorateTerm(Component){globalThis.${marker}.push('old'); return Component;},
    decorateHeader(Component){globalThis.${marker}.push('pending'); return Component;},
    decorateTabs(Component){return Object.freeze(class extends Component {});}
  };`;
  return [
    makeEntry(root, 'missing'),
    makeEntry(root, 'named', "export function onRendererWindow(win){win.__rendererDecoratorHooks.push('named');}"),
    makeEntry(root, 'invalid', 'export default 7;'),
    makeEntry(root, 'active', hook)
  ];
}

function stagingPorts(
  entries: readonly RendererDecoratorEntry[],
  validModule: RendererFixtureModule,
  failedImport: Error
) {
  const loaderCalls: string[] = [];
  const counterCalls: Array<Readonly<{phase: DecoratorPhase; category: string}>> = [];
  const warnings: unknown[][] = [];
  const counts = new Map<string, number>();
  const notices: PluginNotice[] = [];
  const ports: DecoratorLoadPorts = {
    counters: {
      record: (phase, error) => {
        const category = error === 'invalid-module' ? 'invalid-module' : 'TypeError';
        const key = `${phase}:${category}`;
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        counterCalls.push({phase, category});
        return {category, count};
      }
    },
    loadModule: async ({url}) => {
      loaderCalls.push(url);
      if (url === entries[1]?.url) throw failedImport;
      if (url === entries[2]?.url) return {default: 7};
      return {default: validModule};
    },
    warn: (...details) => warnings.push(details)
  };
  return {ports, loaderCalls, counterCalls, warnings, notices};
}

test('decorator staging uses the injected loader, counter and warning ports', async () => {
  const entries: RendererDecoratorEntry[] = [
    {name: 'valid', version: '1.0.0', url: 'https://valid.invalid/plugins/renderer.mjs'},
    {name: 'broken', version: '1.0.0', url: 'https://broken.invalid/plugins/renderer.mjs'},
    {name: 'invalid', version: '1.0.0', url: 'https://invalid.invalid/plugins/renderer.mjs'}
  ];
  const validModule = {decorateTerm: () => {}};
  const failedImport = new TypeError('private path');
  const {ports, loaderCalls, counterCalls, warnings, notices} = stagingPorts(entries, validModule, failedImport);

  const staged = await stageDecorators<RendererFixtureModule>(
    entries,
    (title, body, details) => notices.push({title, body, details}),
    ports
  );

  expect(loaderCalls).toEqual(entries.map(({url}) => url));
  expect(staged).toEqual([{name: 'valid', url: entries[0]?.url, version: '1.0.0', ordinal: 1, mod: validModule}]);
  expect(counterCalls).toEqual([
    {phase: 'load', category: 'TypeError'},
    {phase: 'load', category: 'invalid-module'}
  ]);
  expect(warnings).toEqual([
    [
      'Renderer decorator load failed',
      {plugin: 'broken', entryUrl: 'https:…/renderer.mjs', category: 'TypeError', count: 1}
    ],
    [
      'Renderer decorator load failed',
      {plugin: 'invalid', entryUrl: 'https:…/renderer.mjs', category: 'invalid-module', count: 1}
    ]
  ]);
  expect(notices.map(({body}) => body)).toEqual([
    'Plugin broken failed to load its renderer.mjs. Check Developer Tools for details.',
    'Plugin invalid renderer.mjs must export a default decorator object. Check Developer Tools for details.'
  ]);
  expect(notices[0]?.details?.error).toBe(failedImport);
});

test('an array default export is rejected before staging a renderer decorator', async () => {
  const entry = {name: 'array', version: '1.0.0', url: 'https://array.invalid/renderer.mjs'};
  const warnings: unknown[][] = [];
  const notices: PluginNotice[] = [];
  const staged = await stageDecorators([entry], (title, body) => notices.push({title, body}), {
    loadModule: async () => ({default: []}),
    counters: {record: () => ({category: 'invalid-module', count: 1})},
    warn: (...details) => warnings.push(details)
  });
  expect(staged).toEqual([]);
  expect(notices).toEqual([
    {
      title: 'Plugin load error',
      body: 'Plugin array renderer.mjs must export a default decorator object. Check Developer Tools for details.'
    }
  ]);
  expect(warnings).toHaveLength(1);
});

test('a failed entry can reuse only the still-enabled module at the same URL in its new position', async () => {
  const entries = ['moved', 'broken', 'invalid', 'renamed'].map((name) => ({
    name,
    url: `https://fixtures.invalid/${name}/renderer.mjs`,
    version: '2.0.0'
  }));
  const active = entries.map((entry, index) => ({
    ...entry,
    mod: {source: entry.name},
    ordinal: index + 1,
    version: '1.0.0'
  }));
  const [moved, broken, invalid, renamed] = entries;
  const batch = await stageDecorators(
    [broken, moved, {...invalid, url: broken.url}, {...renamed, name: 'replacement'}],
    () => {},
    {
      counters: {record: () => ({category: 'invalid-module', count: 1})},
      warn: () => {},
      loadModule: async (entry) => {
        if (entry.name === moved.name) return {default: {source: 'fresh'}};
        if (entry.name === invalid.name) return {default: []};
        throw new Error('missing');
      }
    },
    active
  );
  expect(batch).toEqual([
    {...active[1], ordinal: 1},
    {...moved, mod: {source: 'fresh'}, ordinal: 2}
  ]);
});

function replacementEntry({root, marker, startedMarker, gateMarker}: DecoratorFixture) {
  return makeEntry(
    root,
    'replacement',
    `globalThis.${startedMarker}(); await globalThis.${gateMarker}; export default {
          decorateTerm(Component){globalThis.${marker}.push('new'); return Component;},
          onRendererUnload(){globalThis.${marker}.push('unloaded');},
          decorateHeader(Component){globalThis.${marker}.push('disabled'); return Component;}
        };`
  );
}

function partialEntry({root, marker}: DecoratorFixture) {
  return makeEntry(
    root,
    'partial',
    `export default {
      decorateHeader(Component){globalThis.${marker}.push('partial'); return Component;},
      decorateTerm(Component){globalThis.${marker}.push('still-active'); return Component;},
      onRendererUnload(){globalThis.${marker}.push('removed');}
    };`
  );
}

function createRenderProbe(decorate: typeof import('../../lib/utils/plugins').decorate) {
  return (name = 'Term') => {
    const Component = decorate(() => null, name);
    const rendered = new Component({}).render();
    expect(rendered).toBeDefined();
  };
}

function expectRefreshFailure(notices: readonly PluginNotice[]) {
  expect(notices.at(-1)).toEqual({
    title: 'Plugin load error',
    body: 'Cannot refresh browser decorators.',
    details: undefined
  });
}

async function prepareReload(fixture: DecoratorFixture, hooks: string[], notices: PluginNotice[], warnings: unknown[]) {
  const {root, marker, startedMarker, gateMarker} = fixture;
  const failure = {url: ''};
  // Bun caches a removed file across query strings. Fail just its second import.
  const loader = await import('../../lib/utils/renderer-decorators');
  const original = loader.loadDecoratorModule;
  spyOn(loader, 'loadDecoratorModule').mockImplementation(async (entry) => {
    if (entry.url === failure.url) throw new Error('Import failed');
    return original(entry);
  });
  const plugins = await import('../../lib/utils/plugins');
  const renderTerm = createRenderProbe(plugins.decorate);
  await plugins.loadDecorators();
  renderTerm();
  expect(hooks).toEqual(['old']);
  expectInvalidEntries(notices);
  renderTerm('Tabs');
  expect(notices.at(-1)?.details?.error).toBeInstanceOf(TypeError);
  expect(warnings).toContainEqual([
    'Renderer decorator load failed',
    expect.objectContaining({plugin: 'missing', entryUrl: 'file:…/renderer.mjs', category: 'Error'})
  ]);
  expect(JSON.stringify(warnings)).not.toContain(root);

  const reloadStarted = deferred();
  const reloadGate = deferred();
  Reflect.set(globalThis, startedMarker, reloadStarted.release);
  Reflect.set(globalThis, gateMarker, reloadGate.promise);
  const retained = makeEntry(root, 'retained', retainedDecoratorSource(marker));
  return {plugins, renderTerm, reloadStarted, reloadGate, retained, failure};
}

test('partial reload unloads disabled hooks and activates valid peers once staging completes', async () => {
  const root = mkdtempSync(paths.join(tmpdir(), 'renderer-decorators-'));
  const marker = '__rendererDecoratorHooks';
  const startedMarker = '__rendererDecoratorReloadStarted';
  const gateMarker = '__rendererDecoratorReloadGate';
  const fixture = {root, marker, startedMarker, gateMarker};
  const hooks: string[] = [];
  const notices: PluginNotice[] = [];
  const warnings = spyOn(console, 'warn').mockImplementation(() => {});
  let currentEntries: RendererEntry[] = [];

  try {
    Reflect.set(globalThis, marker, hooks);
    currentEntries = initialEntries(fixture);
    let unavailable = false;
    installPluginMocks(() => {
      if (unavailable) throw new TypeError(root);
      return currentEntries;
    }, notices);

    const {plugins, renderTerm, reloadStarted, reloadGate, retained, failure} = await prepareReload(
      fixture,
      hooks,
      notices,
      warnings.mock.calls
    );
    currentEntries = [replacementEntry(fixture), retained];

    const reload = plugins.reload();
    await reloadStarted.promise;
    renderTerm('Header');
    expect(hooks).toEqual(['old', 'pending']);

    reloadGate.release();
    await reload;
    renderTerm();
    expect(hooks).toEqual(['old', 'pending', 'new']);

    failure.url = retained.url;
    currentEntries = [retained, partialEntry(fixture)];
    await plugins.reload();
    renderTerm('Header');
    const loaded = ['old', 'pending', 'new', 'unloaded', 'partial'];
    expect(hooks).toEqual(loaded);
    expect(notices.at(-1)?.body).toContain('Plugin retained failed to load');
    renderTerm('Tab');
    expect(hooks.at(-1)).toBe('retained');

    unavailable = true;
    await plugins.reload();
    expect(warnings.mock.calls.at(-1)).toEqual(['Renderer decorator reload failed', {category: 'TypeError', count: 1}]);
    expectRefreshFailure(notices);
    renderTerm();
    expect(hooks.at(-1)).toBe('still-active');

    unavailable = false;
    currentEntries = [makeEntry(root, 'bad-default', 'export default 7;')];
    await plugins.reload();
    currentEntries = [makeEntry(root, 'bad-array', 'export default [];')];
    await plugins.reload();
    renderTerm('Header');
    expect(hooks).toEqual([...loaded, 'retained', 'still-active', 'retired', 'removed']);
  } finally {
    Reflect.deleteProperty(globalThis, marker);
    Reflect.deleteProperty(globalThis, startedMarker);
    Reflect.deleteProperty(globalThis, gateMarker);
    mock.restore();
    rmSync(root, {recursive: true, force: true});
  }
});

test('serial decorator reloads run in request order', async () => {
  const {serialDecoratorLoader} = await import('../../lib/utils/renderer-decorators');
  const started: string[] = [];
  const firstGate = deferred();
  const load = serialDecoratorLoader(async (name: string) => {
    started.push(name);
    if (name === 'first') await firstGate.promise;
  });

  try {
    const first = load('first');
    const second = load('second');
    await Promise.resolve();
    expect(started).toEqual(['first']);
    firstGate.release();
    await Promise.all([first, second]);
    expect(started).toEqual(['first', 'second']);
  } finally {
    firstGate.release();
  }
});
