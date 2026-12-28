/** @file Keep the first decorated window aligned with plug-in CSS inspection. */
import {expect, test} from 'bun:test';
import {createRemoteCssBinding, registerPluginCssReader, PluginCssPendingError} from '../../app/plugin-css-composition';
import {reportPluginCss} from '../../lib/utils/plugin-css-warnings';

import {initializePluginCssBeforeFirstWindow, inspectingWindowFactory} from '../../app/plugin-css-lifecycle';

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
  remote.bind(() => ({theme: {css: ['legacy']}}));
  reportPluginCss(remote.read, warn);
  expect(warnings[1]).toEqual(['Warning: "theme" plugin uses some deprecated CSS classes (legacy).']);
});
