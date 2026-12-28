/** @file Verify warnings from the decoration delivered to each renderer profile. */
import {loadConfig, reloadConfig} from '../../lib/actions/config';
import {initializeRendererConfig} from '../../lib/bootstrap/renderer-bootstrap';
import {expect, test} from 'bun:test';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {createPluginCssAdvice, type CssPlugin, type RendererConfigPreparation} from '../../app/plugin-css-advice';
import {requirePluginCssSnapshot} from '../../app/plugin-css-composition';
import {pluginCssNotifications} from '../../app/plugin-css-ports';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

test('runtime decoration reports a stateful result without losing other-profile hooks', () => {
  let includeRetiredHook = false;
  let calls = 0;
  const plugin: CssPlugin = {
    _name: 'stateful',
    decorateConfig(config) {
      calls++;
      return {...config, css: `${config.css}${includeRetiredHook ? '.tab_tab{}' : ''}`};
    }
  };
  const profileTheme: CssPlugin = {
    _name: 'profile-theme',
    decorateConfig(config) {
      return {...config, css: `${config.css}${config.css.includes('/* secondary */') ? '.new_tab{}' : ''}`};
    }
  };
  const base = makeParsedConfig({}).config;
  const notices: string[][] = [];
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());
  const ports = {
    getConfigs: () => [base, {...base, css: `${base.css}/* secondary */`}],
    getModules: () => [plugin, profileTheme],
    deprecatedClasses: () => [],
    ...pluginCssNotifications((title, body) => notices.push([title, body]))
  };
  advice.inspect(ports);
  const getDeprecatedConfig = requirePluginCssSnapshot(advice.read);
  const reportRuntimeDecorations = (input: RendererConfigPreparation) => advice.reportRuntimeDecorations(ports, input);
  const original = getDeprecatedConfig();
  expect(original).toEqual({'profile-theme': {css: [], retiredHooks: ['new_tab']}});
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: profile-theme']);

  includeRetiredHook = true;
  const before = {css: base.css, termCSS: base.termCSS};
  const after = plugin.decorateConfig?.(structuredClone(base));
  if (!after) throw new Error('Expected the stateful decorator to return a config');
  reportRuntimeDecorations({
    profile: 'default',
    base: {css: base.css, termCSS: base.termCSS},
    decorations: [{name: 'stateful', before, after: {css: after.css, termCSS: after.termCSS}}]
  });

  expect(calls).toBe(3);
  expect(notices.map(([title]) => title)).toEqual(['Plugin warning: profile-theme', 'Plugin warning: stateful']);
  const firstCachedRead = getDeprecatedConfig();
  const secondCachedRead = getDeprecatedConfig();
  const expected = {
    'profile-theme': {css: [], retiredHooks: ['new_tab']},
    stateful: {css: [], retiredHooks: ['tab_tab']}
  };
  expect(firstCachedRead).toEqual(expected);
  expect(secondCachedRead).toEqual(expected);
  expect(notices).toHaveLength(2);

  const active = {name: 'stateful', before, after: {css: after.css, termCSS: after.termCSS}};
  const cleared = {...active, after: before};
  reportRuntimeDecorations({profile: 'other', base: before, decorations: [active]});
  reportRuntimeDecorations({profile: 'default', base: before, decorations: [cleared]});
  const stillActive = getDeprecatedConfig();
  expect(stillActive).toEqual(expected);
  reportRuntimeDecorations({profile: 'other', base: before, decorations: [cleared]});
  const afterClear = getDeprecatedConfig();
  expect(afterClear).toEqual(original);
  reportRuntimeDecorations({profile: 'default', base: before, decorations: [active]});
  expect(notices).toHaveLength(3);
});

test('delivery replaces inspection for its profile and survives inspection of a second window', () => {
  const base = makeParsedConfig({}).config;
  let active = true;
  const plugin = {
    _name: 'theme',
    decorateConfig: (config: typeof base) => ({...config, css: active ? '.tab_tab{}' : ''})
  };
  const modules: CssPlugin[] = [plugin, {_name: 'other', decorateConfig: (config) => config}];
  const notices: string[] = [];
  const ports = {
    getProfileNames: () => ['default'],
    getConfigs: () => [base],
    getModules: () => modules,
    deprecatedClasses: () => [],
    ...pluginCssNotifications((title) => notices.push(title))
  };
  const advice = createPluginCssAdvice(createCustomCssAdvisoryReporter());
  const read = requirePluginCssSnapshot(advice.read);
  const deliver = () => {
    advice.reportRuntimeDecorations(ports, {
      profile: 'default',
      base,
      decorations: [{name: 'theme', before: base, after: plugin.decorateConfig(base)}]
    });
  };

  advice.inspect(ports);
  const original = read();
  expect(original).toEqual({theme: {css: [], retiredHooks: ['tab_tab']}});
  active = false;
  deliver();
  const cleared = read();
  expect(cleared).toEqual({});
  active = true;
  deliver();
  expect(notices).toEqual(['Plugin warning: theme', 'Plugin warning: theme']);
  active = false;
  advice.inspect(ports);
  const retained = read();
  expect(retained).toEqual(original);
  modules.shift();
  advice.inspect(ports);
  const unloaded = read();
  expect(unloaded).toEqual({});
});

test('renderer loads and reloads the prepared CSS without reading the cached query', () => {
  const base = makeParsedConfig({}).config;
  const delivered: string[] = [];
  const changes = new Set<() => void>();
  let preparations = 0;
  const dispose = initializeRendererConfig({
    actions: {
      loadConfig(config) {
        delivered.push('load ' + config.css);
        return loadConfig(config);
      },
      reloadConfig(config) {
        delivered.push('reload ' + config.css);
        return reloadConfig(config);
      }
    },
    config: {
      getConfig: () => ({...base, css: 'cached'}),
      prepareRendererConfig: () => ({...base, css: 'delivery-' + ++preparations, bellSoundURL: null}),
      subscribe(listener) {
        changes.add(listener);
        return () => changes.delete(listener);
      }
    },
    getBase64FileData: async () => null,
    store: {
      dispatch: () => {},
      getState: () => ({ui: {bellSound: null}, settingsTab: {isActive: false}})
    }
  });
  for (const change of changes) change();
  for (const change of changes) change();
  dispose();
  expect(changes.size).toBe(0);
  expect(delivered).toEqual(['load delivery-1', 'reload delivery-1', 'reload delivery-2', 'reload delivery-3']);
});
