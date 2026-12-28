/** @file Adapt the application snapshot to the shared IPC and remote query. */
import type {IpcCommands} from '@shared/types/common';
import type {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {createPluginCssAdvice, type PluginCssSnapshot} from './plugin-css-advice';
import {createPluginCssLifecycle, type InspectionRecord} from './plugin-css-lifecycle';

export type PluginCssReader = IpcCommands['getDeprecatedConfig'];

export class PluginCssPendingError extends Error {
  constructor() {
    super('Plug-in CSS inspection is pending');
    this.name = 'PluginCssPendingError';
  }
}

/** Example: a pending snapshot rejects a premature IPC read instead of returning a clean result. */
export function requirePluginCssSnapshot(read: () => PluginCssSnapshot): PluginCssReader {
  return () => {
    const snapshot = read();
    if (snapshot.kind === 'pending') throw new PluginCssPendingError();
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

/** Example: wire the IPC and remote readers to one process-owned inspection. */
export function createPluginCssReaders({
  reporter,
  now,
  record
}: {
  reporter: ReturnType<typeof createCustomCssAdvisoryReporter>;
  now(): number;
  record(value: InspectionRecord): void;
}) {
  const cssAdvice = createPluginCssAdvice(reporter);
  const advice = createPluginCssLifecycle(cssAdvice, {now, record});
  const read = requirePluginCssSnapshot(advice.read);
  return {advice, read, reportRuntimeDecorations: cssAdvice.reportRuntimeDecorations};
}

/** Example: an early remote query reports pending until startup supplies the process reader. */
export function createRemoteCssBinding() {
  let reader: PluginCssReader | undefined;
  return {
    bind(read: PluginCssReader) {
      if (reader) throw new Error('Plug-in CSS reader already bound');
      reader = read;
    },
    read(): ReturnType<PluginCssReader> {
      if (!reader) throw new PluginCssPendingError();
      return reader();
    }
  };
}
