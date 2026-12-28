/** @file Adapt the application snapshot to the shared IPC and remote query. */
import type {IpcCommands} from '@shared/types/common';
import {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {createPluginCssAdvice, type PluginCssSnapshot} from './plugin-css-advice';

export type PluginCssReader = IpcCommands['getDeprecatedConfig'];

/** Example: a pending snapshot rejects a premature IPC read instead of returning a clean result. */
export function requirePluginCssSnapshot(read: () => PluginCssSnapshot): PluginCssReader {
  return () => {
    const snapshot = read();
    if (snapshot.kind === 'pending') throw new Error('Plug-in CSS inspection is pending');
    return snapshot.findings;
  };
}

/** Example: registerPluginCssReader(ipcMain, reader) exposes only the snapshot query. */
export function registerPluginCssReader(
  ipc: {handle(channel: 'getDeprecatedConfig', reader: PluginCssReader): void},
  read: PluginCssReader
) {
  ipc.handle('getDeprecatedConfig', read);
}

/** Example: attach the cached reader and refresh after a window hook changes theme state. */
export function windowCssCommands<Window>(
  hooks: {onWindowClass(window: Window): void; onWindow(window: Window): void},
  inspect: () => void,
  getDeprecatedConfig: PluginCssReader
) {
  return {
    getDeprecatedConfig,
    onWindowClass(window: Window) {
      hooks.onWindowClass(window);
      inspect();
    },
    onWindow(window: Window) {
      hooks.onWindow(window);
      inspect();
    }
  };
}

// Electron remote requires the module by path. Both entry points must bind
// the same reader without consulting the mutable plug-in surface on app.
export const pluginCssAdvice = createPluginCssAdvice(createCustomCssAdvisoryReporter(), {
  now: () => performance.now(),
  record: (record) => console.debug('[plugin-css] inspection', record)
});
export const readPluginCss = requirePluginCssSnapshot(pluginCssAdvice.read);
