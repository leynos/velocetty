/** @file Drive browser component and reducer hooks through startup, failed registration and replacement. */
import {expect, mock, spyOn, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {registerModuleMock} from '../testUtils/mock-module';

const components = ['Tab', 'Hyper', 'Header', 'Terms', 'Notifications', 'Settings'];

function entry(root: string, name: string, source: string) {
  const file = path.join(root, name + '.mjs');
  writeFileSync(file, source);
  return {name, url: pathToFileURL(file).href, version: '1.0.0'};
}

function browserPlugin(name: string) {
  const hooks = components.map(
    (key) => `decorate${key}(Component) { globalThis.__registeredComponents.push('${key}'); return Component; }`
  );
  return `export default {
    reduceUI(state) { return {...state, plugin: '${name}'}; },
    ${hooks.join(',')}
  };`;
}

test('existing consumers use the committed batch and omit a failed window hook', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'renderer-hooks-'));
  const calls: string[] = [];
  const notices: string[] = [];
  const entries = [
    entry(root, 'active', browserPlugin('active')),
    entry(
      root,
      'broken',
      `export default {
      onRendererWindow(){ throw new Error('failed'); },
      reduceUI(state){ return {...state, plugin: 'broken'}; }
    };`
    )
  ];
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    Reflect.set(globalThis, '__registeredComponents', calls);
    registerModuleMock('../../lib/transport/window-bridge', () => ({
      hasBridge: () => true,
      readWindowOrThrow: () => ({entries, deprecated: {}})
    }));
    registerModuleMock('../../lib/utils/config', () => ({getConfig: () => ({}), subscribe: () => () => {}}));
    registerModuleMock('../../lib/utils/notify', () => ({
      default: (_title: string, body: string) => notices.push(body)
    }));
    const plugins = await import('../../lib/utils/plugins');
    const {default: reduce} = await import('../../lib/reducers/ui');
    const dispatch = () => reduce(undefined, {type: 'UI_FONT_SIZE_RESET'});
    await plugins.loadDecorators();
    expect(dispatch()).toHaveProperty('plugin', 'active');
    expect(notices).toHaveLength(1);
    for (const name of components) {
      const Component = plugins.decorate(() => null, name);
      expect(new Component({}).render()).toBeDefined();
    }
    expect(calls).toEqual(components);
    entries.splice(0, 2, entry(root, 'next', browserPlugin('next')));
    await plugins.reload();
    expect(dispatch()).toHaveProperty('plugin', 'next');
    entries.length = 0;
    await plugins.reload();
    expect(dispatch()).not.toHaveProperty('plugin');
  } finally {
    Reflect.deleteProperty(globalThis, '__registeredComponents');
    warn.mockRestore();
    mock.restore();
    rmSync(root, {recursive: true, force: true});
  }
});
