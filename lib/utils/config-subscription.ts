/** @file Bind the two renderer configuration event sources for one subscription lifetime. */
import type {IpcRendererEvent} from 'electron';

type ConfigListener = (event: IpcRendererEvent, ...args: unknown[]) => void;
type ConfigEvents = {
  on(event: string, listener: ConfigListener): void;
  removeListener(event: string, listener: ConfigListener): void;
};

/** Example: const dispose = subscribeToConfig(ipcRenderer, reload); dispose() removes both listeners. */
export function subscribeToConfig(ipc: ConfigEvents, listener: ConfigListener) {
  const events = ['config change', 'plugins change'];
  for (const event of events) ipc.on(event, listener);
  return () => {
    for (const event of events) ipc.removeListener(event, listener);
  };
}
