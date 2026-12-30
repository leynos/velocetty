/** @file Keep the first decorated window aligned with plug-in CSS inspection. */
import {expect, test} from 'bun:test';
import type {IpcCommands} from '@shared/types/common';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {createPluginCssAdvice, type PluginCssPorts, type CssPlugin} from '../../app/plugin-css-advice';
import {createRemoteCssBinding, registerPluginCssReader, PluginCssPendingError} from '../../app/plugin-css-composition';
import {
  createPluginCssLifecycle,
  initializePluginCssBeforeFirstWindow,
  inspectingWindowFactory,
  type InspectionRecord
} from '../../app/plugin-css-lifecycle';
import {reportPluginCss} from '../../lib/utils/plugin-css-warnings';
import {makeParsedConfig} from '../testUtils/config-watch-harness';

const validCssReader: IpcCommands['getDeprecatedConfig'] = () => ({
  legacy: {css: ['old']},
  theme: {css: [], retiredHooks: ['tab_tab']}
});

// @ts-expect-error A single string would be iterated as individual characters.
const invalidCssReader: IpcCommands['getDeprecatedConfig'] = () => ({theme: {css: [], retiredHooks: 'tab_tab'}});
// @ts-expect-error A module query alone cannot inspect configuration or deliver advisories.
const incompletePluginCssPorts: PluginCssPorts = {getModules: () => []};

test('the app factory stays bound while onApp and CSS inspection precede the first window', () => {
  const calls: string[] = [];
  let pluginCss = '.tab_tab{}';
  let inspectedCss: string | undefined;
  let firstWindowCss: string | undefined;
  const createWindow = () => {
    calls.push('first window');
    firstWindowCss = pluginCss;
  };
  let appCreateWindow: typeof createWindow | undefined;
  let lifecycleCreateWindow: typeof createWindow | undefined;

  initializePluginCssBeforeFirstWindow({
    bindInspectingWindowFactory: () => {
      calls.push('bind app.createWindow');
      appCreateWindow = createWindow;
    },
    registerWindowLifecycle: () => {
      calls.push('register window lifecycle');
      lifecycleCreateWindow = createWindow;
    },
    onApp: () => {
      expect(appCreateWindow).toBe(createWindow);
      expect(lifecycleCreateWindow).toBe(createWindow);
      calls.push('onApp');
      pluginCss = '';
    },
    makeMenu: () => calls.push('make menu'),
    subscribeToPluginChanges: () => calls.push('subscribe to plug-in changes'),
    bindWindowFactory: () => calls.push('bind normal factory'),
    startCssInspection: () => {
      calls.push('inspect CSS');
      inspectedCss = pluginCss;
    },
    subscribeToConfigChanges: () => calls.push('subscribe to config changes'),
    createInitialWindow: createWindow
  });

  expect(calls).toEqual([
    'bind app.createWindow',
    'register window lifecycle',
    'onApp',
    'make menu',
    'subscribe to plug-in changes',
    'inspect CSS',
    'bind normal factory',
    'subscribe to config changes',
    'first window'
  ]);
  expect(inspectedCss).toBe('');
  expect(firstWindowCss).toBe(inspectedCss);
  expect(appCreateWindow).toBe(createWindow);
  expect(lifecycleCreateWindow).toBe(createWindow);
});

test('onApp can create a window before removing its retired rule', () => {
  let css = '.tab_tab{}';
  let open = () => {
    seen.push('unbound');
  };
  const seen: string[] = [];
  initializePluginCssBeforeFirstWindow({
    bindInspectingWindowFactory: () => {
      open = inspectingWindowFactory(
        () => seen.push('inspection ' + css),
        () => {
          seen.push('window ' + css);
        }
      );
    },
    registerWindowLifecycle: () => {},
    onApp: () => {
      open();
      css = '';
    },
    makeMenu: () => {},
    subscribeToPluginChanges: () => {},
    bindWindowFactory: () => {
      open = () => {
        seen.push('window ' + css);
      };
    },
    startCssInspection: () => seen.push('start ' + css),
    subscribeToConfigChanges: () => {},
    createInitialWindow: () => open()
  });
  expect(seen).toEqual(['inspection .tab_tab{}', 'window .tab_tab{}', 'start ', 'window ']);
});

test('remote and IPC share the injected reader while another process stays pending', () => {
  const remote = createRemoteCssBinding();
  const other = createRemoteCssBinding();
  const findings = {theme: {css: ['legacy']}};
  const read = () => findings;
  const handlers: Array<typeof remote.read> = [];
  registerPluginCssReader({handle: (_, handler) => handlers.push(handler)}, read);
  remote.bind(read);
  expect(remote.read()).toBe(findings);
  expect(handlers[0]?.()).toBe(findings);
  expect(other.read).toThrow(PluginCssPendingError);
  expect(() => remote.bind(() => ({}))).toThrow('already bound');
});

test('a pending remote read warns once without interrupting loading and can retry', () => {
  const remote = createRemoteCssBinding();
  const warnings: unknown[][] = [];
  const warn = (...fields: unknown[]) => warnings.push(fields);
  reportPluginCss(remote.read, warn);
  expect(warnings).toEqual([['Plug-in CSS findings unavailable. The next plug-in reload will retry.']]);
  reportPluginCss(() => {
    throw new Error('private');
  }, warn);
  expect(warnings.pop()).toEqual(['Plug-in CSS reader failed. The next plug-in reload will retry.']);
  remote.bind(() => ({theme: {css: ['legacy']}}));
  reportPluginCss(remote.read, warn);
  expect(warnings[1]).toEqual(['Warning: "theme" plugin uses some deprecated CSS classes (legacy).']);
});

test('lifecycle records each inspection trigger and cumulative outcomes', () => {
  const config = {...makeParsedConfig({}).config, css: ''};
  const plugin: CssPlugin = {
    _name: 'theme',
    decorateConfig: (current) => ({...current, css: `${current.css}.tab_tab{}`})
  };
  const broken: CssPlugin = {
    _name: 'broken',
    decorateConfig: () => {
      throw new Error('private');
    }
  };
  const configChanges: Array<() => void> = [];
  const pluginChanges: Array<() => void> = [];
  const ports: PluginCssPorts = {
    getProfileConfigs: () => [{name: 'default', config}],
    getModules: () => [plugin, broken],
    deprecatedClasses: () => [],
    warnPlugin: () => {},
    reportFailure: () => {},
    onConfigChange: (refresh) => configChanges.push(refresh),
    onPluginChange: (refresh) => pluginChanges.push(refresh)
  };
  let tick = 0;
  const observations: InspectionRecord[] = [];
  const lifecycle = createPluginCssLifecycle(createPluginCssAdvice(createCustomCssAdvisoryReporter()), {
    now: () => tick++,
    record: (value) => observations.push(value)
  });

  lifecycle.start(ports);
  configChanges[0]?.();
  pluginChanges[0]?.();
  lifecycle.inspect(ports);

  expect(observations).toEqual(
    (['startup', 'config', 'plugin', 'window'] as const).map((trigger, index) => ({
      trigger,
      durationMs: 1,
      runs: index + 1,
      decoratorFailures: index + 1,
      retiredHooks: index + 1
    }))
  );
});

test('the query accepts legacy findings and requires typed hooks and complete inspection ports', () => {
  expect(validCssReader().theme?.retiredHooks).toEqual(['tab_tab']);
  void invalidCssReader;
  void incompletePluginCssPorts;
});
