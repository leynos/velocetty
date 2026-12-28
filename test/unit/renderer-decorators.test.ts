/**
 * @file Exercise browser decorator staging and atomic replacement with real ES modules.
 * Invalid exports and failed imports leave the prior active batch in place.
 */
import {expect, mock, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import paths from 'node:path';
import {pathToFileURL} from 'node:url';
import {registerModuleMock} from '../testUtils/mock-module';

type RendererEntry = Readonly<{name: string; version: string | null; url: string}>;
type PluginNotice = Readonly<{title: string; body: string; details?: Readonly<{error?: unknown}>}>;

const makeEntry = (root: string, name: string, source?: string): RendererEntry => {
  const file = paths.join(root, `${name}.mjs`);
  if (source !== undefined) writeFileSync(file, source);
  return {name, version: '1.0.0', url: pathToFileURL(file).href};
};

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

function initialEntries(root: string, marker: string) {
  const hook = `export default {decorateTerm(Component){globalThis.${marker}.push('old'); return Component;}};`;
  return [
    makeEntry(root, 'missing'),
    makeEntry(root, 'named', "export function onRendererWindow(win){win.__rendererDecoratorHooks.push('named');}"),
    makeEntry(root, 'invalid', 'export default 7;'),
    makeEntry(root, 'active', hook)
  ];
}

test('decorator reload stages a complete batch and preserves active hooks while importing', async () => {
  const root = mkdtempSync(paths.join(tmpdir(), 'renderer-decorators-'));
  const marker = '__rendererDecoratorHooks';
  const startedMarker = '__rendererDecoratorReloadStarted';
  const gateMarker = '__rendererDecoratorReloadGate';
  const hooks: string[] = [];
  const notices: PluginNotice[] = [];
  const warnings = spyOn(console, 'warn').mockImplementation(() => {});
  let currentEntries: RendererEntry[] = [];

  try {
    Reflect.set(globalThis, marker, hooks);
    currentEntries = initialEntries(root, marker);
    let unavailable = false;
    installPluginMocks(() => {
      if (unavailable) throw new TypeError(root);
      return currentEntries;
    }, notices);

    const plugins = await import('../../lib/utils/plugins');
    const renderTerm = () => {
      const Component = plugins.decorate(() => null, 'Term');
      const rendered = new Component({}).render();
      expect(rendered).toBeDefined();
    };

    await plugins.loadDecorators();
    renderTerm();
    expect(hooks).toEqual(['old']);
    expectInvalidEntries(notices);
    expect(warnings.mock.calls).toContainEqual([
      'Renderer decorator load failed',
      expect.objectContaining({plugin: 'missing', entryUrl: 'file:…/renderer.mjs', category: 'Error'})
    ]);
    expect(JSON.stringify(warnings.mock.calls)).not.toContain(root);

    const reloadStarted = deferred();
    const reloadGate = deferred();
    Reflect.set(globalThis, startedMarker, reloadStarted.release);
    Reflect.set(globalThis, gateMarker, reloadGate.promise);
    currentEntries = [
      makeEntry(
        root,
        'replacement',
        `globalThis.${startedMarker}(); await globalThis.${gateMarker}; export default {decorateTerm(Component){globalThis.${marker}.push('new'); return Component;}};`
      )
    ];

    const reload = plugins.reload();
    await reloadStarted.promise;
    renderTerm();
    expect(hooks).toEqual(['old']);

    reloadGate.release();
    await reload;
    renderTerm();
    expect(hooks).toEqual(['old', 'new']);

    unavailable = true;
    await plugins.reload();
    expect(warnings.mock.calls.at(-1)).toEqual(['Renderer decorator reload failed', {category: 'TypeError', count: 1}]);
    expect(notices.at(-1)).toEqual({
      title: 'Plugin load error',
      body: 'Cannot refresh browser decorators.',
      details: undefined
    });
    renderTerm();
    // Reusing the cached component should not run the decorator again.
    expect(hooks).toEqual(['old', 'new']);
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
  let releaseFirst: (() => void) | undefined;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const load = serialDecoratorLoader(async (name: string) => {
    started.push(name);
    if (name === 'first') await firstGate;
  });

  try {
    const first = load('first');
    const second = load('second');
    await Promise.resolve();
    expect(started).toEqual(['first']);
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(started).toEqual(['first', 'second']);
  } finally {
    releaseFirst?.();
  }
});
