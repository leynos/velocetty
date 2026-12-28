/**
 * @file Drive the production plug-in loader, CSS inspection and renderer warning adapter.
 *
 * Module resolution uses local fixtures. The loaded decorators, configuration
 * snapshots and notification command follow the same path as app/plugins.ts.
 */
import path from 'node:path';
import {expect, test} from 'bun:test';
import {createPluginLoader} from '../../app/plugins-load';
import {startPluginCssAdvice, type CssPlugin} from '../../app/plugin-css-advice';
import {warnPluginCss} from '../../lib/utils/plugin-css-warnings';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

const guide = 'https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.';

function load(fixtures: Record<string, CssPlugin>) {
  const loader = createPluginLoader<CssPlugin>({
    availableExtensions: new Set(['decorateConfig']),
    log: () => {},
    warn: (message) => {
      throw new Error(message);
    },
    notify: (title) => {
      throw new Error(title);
    },
    requireModule: <T>(request: string) => {
      const name = path.basename(request);
      // SAFETY: The production loader requests either the manifest or the module at its directory.
      return (name === 'package.json' ? {version: '1.0.0'} : fixtures[name]) as T;
    }
  });
  return loader(Object.keys(fixtures).map((name) => path.resolve('local', name)));
}

function start(modules: CssPlugin[]) {
  const base = {...makeParsedConfig({}).config, css: '.header_header{}'};
  const notices: string[][] = [];
  const configChanges: Array<() => void> = [];
  const pluginChanges: Array<() => void> = [];
  const getDeprecatedConfig = startPluginCssAdvice({
    getConfig: () => base,
    getModules: () => modules,
    deprecatedClasses: ({css}) => (css.includes('.x-screen') ? ['x-screen'] : []),
    notify: (title, body) => notices.push([title, body]),
    onConfigChange: (refresh) => configChanges.push(refresh),
    onPluginChange: (refresh) => pluginChanges.push(refresh)
  });
  return {
    base,
    notices,
    getDeprecatedConfig,
    reload: () => configChanges.forEach((refresh) => refresh()),
    reloadPlugins: () => pluginChanges.forEach((refresh) => refresh())
  };
}

test('only a new selector warrants a named warning and a renderer finding', () => {
  let decorations = 0;
  const modules = load({
    localTheme: {
      decorateConfig(config) {
        decorations++;
        config.css += '.tab_tab{}';
        return config;
      }
    },
    inherited: {decorateConfig: (config) => config}
  });
  const {base, notices, getDeprecatedConfig, reload, reloadPlugins} = start(modules);
  expect(base.css).toBe('.header_header{}');
  const warning = ['Plugin warning: localTheme', `Retired CSS selectors: .tab_tab. See ${guide}`];
  expect(notices).toEqual([warning]);
  const snapshot = getDeprecatedConfig();
  expect(snapshot).toEqual({localTheme: {css: [], retiredHooks: ['tab_tab']}});
  snapshot.localTheme.retiredHooks?.push('changed');
  const messages: unknown[][] = [];
  warnPluginCss(getDeprecatedConfig(), (...fields) => messages.push(fields));
  expect(messages).toEqual([['Retired CSS selectors in plugin', 'localTheme', ['tab_tab']]]);
  expect(decorations).toBe(1);
  expect(notices).toEqual([warning]);
  reload();
  reloadPlugins();
  expect(decorations).toBe(3);
  expect(notices).toEqual([warning]);
  base.css += '.tab_tab{}';
  reload();
  expect(getDeprecatedConfig()).toEqual({});
  base.css = '';
  reload();
  expect(notices).toEqual([warning, warning]);
});

test('changed findings warn again and unloading a plug-in rearms its warning', () => {
  let extra = '.tab_tab{}';
  const modules = load({theme: {decorateConfig: (config) => ({...config, css: config.css + extra})}});
  const {notices, getDeprecatedConfig, reloadPlugins} = start(modules);
  extra = '.tabs_nav{}';
  reloadPlugins();
  expect(getDeprecatedConfig()).toEqual({theme: {css: [], retiredHooks: ['tabs_nav']}});
  const removed = modules.splice(0);
  reloadPlugins();
  expect(getDeprecatedConfig()).toEqual({});
  modules.push(...removed);
  reloadPlugins();
  expect(notices.map(([, body]) => body)).toEqual([
    `Retired CSS selectors: .tab_tab. See ${guide}`,
    `Retired CSS selectors: .tabs_nav. See ${guide}`,
    `Retired CSS selectors: .tabs_nav. See ${guide}`
  ]);
});

test('a failed decoration is reported by the command and does not block the next plug-in', () => {
  const {getDeprecatedConfig, notices} = start(
    load({
      broken: {
        decorateConfig: () => {
          throw new Error('private');
        }
      },
      legacy: {decorateConfig: (config) => ({...config, css: '.x-screen{}'})}
    })
  );
  expect(getDeprecatedConfig()).toEqual({legacy: {css: ['x-screen'], retiredHooks: []}});
  expect(notices).toEqual([['Plugin error!', '"broken" has encountered an error. Check Developer Tools for details.']]);
  const messages: unknown[][] = [];
  warnPluginCss({legacy: {css: ['x-screen']}}, (...fields) => messages.push(fields));
  expect(messages).toEqual([['Warning: "legacy" plugin uses some deprecated CSS classes (x-screen).']]);
});
