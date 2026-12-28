/** @file Adapt the application snapshot to the shared IPC and remote query. */
import type {IpcCommands} from '@shared/types/common';
import type {PluginCssSnapshot} from './plugin-css-advice';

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
