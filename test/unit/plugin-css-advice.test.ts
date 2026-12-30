/**
 * @file Drive the production plug-in loader, CSS inspection and notification command.
 *
 * Module resolution uses local fixtures. The loaded decorators, configuration
 * snapshots and notification command follow the same path as app/plugins.ts.
 */
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import type {configOptions} from '@shared/types/config';
import path from 'node:path';
import {expect, test} from 'bun:test';
import {createPluginLoader} from '../../app/plugins-load';
import {createPluginCssAdvice, type PluginCssPorts, type CssPlugin} from '../../app/plugin-css-advice';
import {createPluginCssLifecycle} from '../../app/plugin-css-lifecycle';
import {
  createPluginCssReaders,
  createRemoteCssBinding,
  requirePluginCssSnapshot,
  registerPluginCssReader,
  windowCssCommands
} from '../../app/plugin-css-composition';
import {pluginCssNotifications} from '../../app/plugin-css-ports';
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

function fixture(modules: CssPlugin[]) {
  const base = {...makeParsedConfig({}).config, css: '.header_header{}'};
  const notices: string[][] = [];
  const configChanges: Array<() => void> = [];
  const pluginChanges: Array<() => void> = [];
  const advice = createPluginCssLifecycle(createPluginCssAdvice(createCustomCssAdvisoryReporter()));
  const ports: PluginCssPorts = {
    getProfileConfigs: () => [{name: 'default', config: base}],
    getModules: () => modules,
    deprecatedClasses: ({css}) => (css.includes('.x-screen') ? ['x-screen'] : []),
    ...pluginCssNotifications((title, body) => notices.push([title, body])),
    onConfigChange: (refresh) => configChanges.push(refresh),
    onPluginChange: (refresh) => pluginChanges.push(refresh)
  };
  return {
    base,
    notices,
    ports,
    advice,
    getDeprecatedConfig: requirePluginCssSnapshot(advice.read),
    reload: () => configChanges.forEach((refresh) => refresh()),
    reloadPlugins: () => pluginChanges.forEach((refresh) => refresh())
  };
}

function start(modules: CssPlugin[]) {
  const context = fixture(modules);
  context.advice.start(context.ports);
  return context;
}

test('the injected IPC reader distinguishes pending inspection from a clean snapshot', () => {
  const {advice, ports} = fixture([]);
  expect(advice.read()).toEqual({kind: 'pending'});
  const reader = requirePluginCssSnapshot(advice.read);
  const handlers: Array<typeof reader> = [];
  registerPluginCssReader(
    {
      handle(channel, reader) {
        expect(channel).toBe('getDeprecatedConfig');
        handlers.push(reader);
      }
    },
    reader
  );
  expect(handlers).toHaveLength(1);
  expect(handlers[0]).toThrow('Plug-in CSS inspection is pending');
  advice.start(ports);
  expect(handlers[0]()).toEqual({});
  expect(() => advice.start(ports)).toThrow('Plug-in CSS inspection already started');
});

test('advice reads and inspections have no instrumentation dependency', () => {
  const {ports} = fixture(load({theme: {decorateConfig: append}}));
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());

  expect(advice.read()).toEqual({kind: 'pending'});
  expect(advice.inspect(ports)).toEqual({decoratorFailures: 0, retiredHooks: 1});
  expect(advice.read()).toEqual({kind: 'ready', findings: {theme: {css: [], retiredHooks: ['tab_tab']}}});
});

test('profiles chain decorators in order and merge findings once without inheriting earlier names', () => {
  let calls = 0;
  const modules = load({
    first: {
      decorateConfig(config) {
        config.fontSize++;
        config.css += '.tabs_nav{}.x-screen{}';
        return config;
      }
    },
    second: {
      decorateConfig(config) {
        calls++;
        if (config.fontSize === 21) config.css += '.tab_tab{}';
        return config;
      }
    }
  });
  const {base, ports, advice, notices, reloadPlugins} = fixture(modules);
  const ordinary = {...base, fontSize: 12};
  const large = {...base, fontSize: 20};
  advice.start({
    ...ports,
    getProfileConfigs: () => [
      {name: 'default', config: ordinary},
      {name: 'other', config: large}
    ]
  });
  const expected = {
    first: {css: ['x-screen'], retiredHooks: ['tabs_nav']},
    second: {css: [], retiredHooks: ['tab_tab']}
  };
  const read = requirePluginCssSnapshot(advice.read);
  const first = read();
  const second = read();
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
  expect(first).not.toBe(second);
  expect(calls).toBe(2);
  expect(large.fontSize).toBe(20);
  expect(ordinary.css).toBe(base.css);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first', 'Plugin warning: second']);
  reloadPlugins();
  expect(calls).toBe(4);
  expect(notices).toHaveLength(2);
});

test('restoring a hook from the undecorated profile after another decorator removes it stays clean', () => {
  const modules = load({
    remove: {decorateConfig: (config) => ({...config, css: ''})},
    restore: {decorateConfig: (config) => ({...config, css: '.header_header{}'})}
  });
  const {getDeprecatedConfig, notices} = start(modules);
  expect(getDeprecatedConfig()).toEqual({});
  expect(notices).toEqual([]);
});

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

test('a throwing decorator retains its CSS mutation and does not block the next plug-in', () => {
  const broken: CssPlugin = {
    decorateConfig(config) {
      config.css += '.tab_tab{}';
      throw new Error('private');
    }
  };
  const legacy: CssPlugin = {decorateConfig: (config) => ({...config, css: '.x-screen{}'})};
  const {getDeprecatedConfig, notices} = start(load({broken, legacy}));
  expect(getDeprecatedConfig()).toEqual({
    broken: {css: [], retiredHooks: ['tab_tab']},
    legacy: {css: ['x-screen'], retiredHooks: []}
  });
  expect(notices).toEqual([
    ['Plugin error!', '"broken" has encountered an error. Check Developer Tools for details.'],
    ['Plugin warning: broken', `Retired CSS selectors: .tab_tab. See ${guide}`]
  ]);
  const messages: unknown[][] = [];
  warnPluginCss({legacy: {css: ['x-screen']}}, (...fields) => messages.push(fields));
  expect(messages).toEqual([['Warning: "legacy" plugin uses some deprecated CSS classes (x-screen).']]);
});

const append = (config: configOptions) => ({...config, css: config.css + '.tab_tab{}'});

test('two decorators adding the same retired hook each receive a warning', () => {
  const modules = load({
    first: {decorateConfig: append},
    unchanged: {decorateConfig: (config) => config},
    second: {decorateConfig: append}
  });
  const {notices} = start(modules);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first', 'Plugin warning: second']);
});

test('replacement of a retired rule belongs to its decorator, unrelated additions do not', () => {
  const modules = load({
    first: {decorateConfig: (config) => ({...config, css: '.tab_tab { color: red }'})},
    unrelated: {decorateConfig: (config) => ({...config, css: '.ordinary {} ' + config.css})},
    replacement: {decorateConfig: (config) => ({...config, css: '.tab_tab { color: blue }'})}
  });
  const {notices} = start(modules);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first', 'Plugin warning: replacement']);
});

test('adding only a CSS comment leaves the first decorator as the sole contributor', () => {
  const modules = load({
    first: {decorateConfig: append},
    metadata: {decorateConfig: (config) => ({...config, css: '/* theme metadata */' + config.css})},
    notes: {decorateConfig: (config) => ({...config, css: config.css.replace('{}', '{/* note */}')})}
  });
  const {base, notices, advice, ports} = fixture(modules);
  base.css = '';
  advice.start(ports);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first']);
});

test('a layer declaration does not claim the following decorator’s selector', () => {
  const modules = load({
    first: {decorateConfig: append},
    layer: {decorateConfig: (config) => ({...config, css: '@layer theme;' + config.css})}
  });
  const {base, notices, advice, ports} = fixture(modules);
  base.css = '';
  advice.start(ports);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first']);
});

test('formatting inherited CSS preserves ownership but changing literal whitespace does not', () => {
  const modules = load({
    first: {decorateConfig: (config) => ({...config, css: '.tab_tab { color: red; content: "a b"; }'})},
    spaces: {decorateConfig: (config) => ({...config, css: config.css.replace('{ ', '{  ')})},
    declaration: {decorateConfig: (config) => ({...config, css: config.css.replace('color:', 'color :')})},
    compact: {decorateConfig: (config) => ({...config, css: '.tab_tab{color:red;content:"a b";}'})},
    literal: {decorateConfig: (config) => ({...config, css: config.css.replace('a b', 'a  b')})}
  });
  const {base, notices, advice, ports} = fixture(modules);
  base.css = '';
  advice.start(ports);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first', 'Plugin warning: literal']);
});

test('a descendant pseudo-class is distinct from a pseudo-class on the retired selector', () => {
  const modules = load({
    first: {decorateConfig: (config) => ({...config, css: '.tab_tab:hover { color: red; }'})},
    descendant: {decorateConfig: (config) => ({...config, css: config.css.replace(':hover', ' :hover')})}
  });
  const {base, notices, advice, ports} = fixture(modules);
  base.css = '';
  advice.start(ports);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: first', 'Plugin warning: descendant']);
});

test('a window hook can enable CSS after startup while reads leave advice unchanged', () => {
  let enabled = false;
  let calls = 0;
  const plugin = {
    _name: 'late',
    onWindowClass() {
      enabled = true;
    },
    decorateConfig(config: configOptions) {
      calls++;
      if (enabled) config.css += '.tab_tab {}';
      return config;
    }
  };
  const {advice, ports, base, notices, getDeprecatedConfig} = start([plugin]);
  const commands = windowCssCommands(
    {onWindowClass: plugin.onWindowClass, onWindow() {}},
    () => advice.inspect(ports),
    getDeprecatedConfig
  );
  expect(commands.getDeprecatedConfig()).toEqual({});
  commands.onWindowClass({});
  const snapshot = {late: {css: [], retiredHooks: ['tab_tab']}};
  expect(commands.getDeprecatedConfig()).toEqual(snapshot);
  expect(calls).toBe(2);
  enabled = false;
  for (let read = 0; read < 2; read++) {
    expect(plugin.decorateConfig(structuredClone(base)).css).toBe(base.css);
    expect(commands.getDeprecatedConfig()).toEqual(snapshot);
  }
  expect(calls).toBe(4);
  commands.onWindowClass({});
  expect(notices).toHaveLength(1);
});

test('onWindow refreshes CSS on first load and every successful plug-in reload', () => {
  let style = '';
  let next = '.tab_tab {}';
  const plugin = {
    _name: 'window-theme',
    onWindowClass() {},
    onWindow() {
      style = next;
    },
    decorateConfig(config: configOptions) {
      config.css += style;
      return config;
    }
  };
  const {advice, ports, notices, getDeprecatedConfig} = start([plugin]);
  const commands = windowCssCommands(plugin, () => advice.inspect(ports), getDeprecatedConfig);
  commands.onWindowClass({});
  expect(commands.getDeprecatedConfig()).toEqual({});
  commands.onWindow({});
  expect(commands.getDeprecatedConfig()['window-theme']?.retiredHooks).toEqual(['tab_tab']);
  commands.onWindow({});
  expect(notices).toHaveLength(1);
  next = '';
  commands.onWindow({});
  expect(commands.getDeprecatedConfig()).toEqual({});
  next = '.tab_tab {}';
  commands.onWindow({});
  expect(notices).toHaveLength(2);
});

test('the remote reader uses the composed snapshot without an Electron app', () => {
  const {ports} = fixture(load({theme: {decorateConfig: append}}));
  const {advice, read} = createPluginCssReaders({
    reporter: createCustomCssAdvisoryReporter(),
    now: () => 0,
    record: () => {}
  });
  const {read: readPluginCss, bind} = createRemoteCssBinding();
  bind(read);
  advice.inspect(ports);
  expect(readPluginCss()).toEqual({theme: {css: [], retiredHooks: ['tab_tab']}});
});
