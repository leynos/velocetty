/** @file Keep the first decorated window aligned with plug-in CSS inspection. */
import {expect, test} from 'bun:test';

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
