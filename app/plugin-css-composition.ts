/**
 * @file Adapt plug-in CSS snapshots for renderer delivery, IPC and remote queries.
 * createPluginCssReaders wraps inspection and reportRuntimeDecorations from
 * plugin-css-advice.ts. createRendererConfigCommand uses app/plugins.ts decoration
 * for deliverRendererConfig in lib/utils/config.ts. createRemoteCssBinding shares the reader.
 */
import type {configOptions} from '@shared/types/config';
import type {IpcCommands} from '@shared/types/common';
import type {createCustomCssAdvisoryReporter} from './config/custom-css/advisory-reporter';
import {
  createPluginCssAdvice,
  type PluginCssInspectionPorts,
  type PluginCssSnapshot,
  type RendererConfigPreparation
} from './plugin-css-advice';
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

type DeliveryRecord = Readonly<{
  trigger: 'renderer';
  runs: number;
  failures: number;
  retiredHooks: number;
  durationMs: number;
}>;

function rendererReporter(advice: ReturnType<typeof createPluginCssAdvice>, now: () => number) {
  let runs = 0;
  let failures = 0;
  let retiredHooks = 0;
  return (
    ports: PluginCssInspectionPorts,
    input: RendererConfigPreparation,
    record: (event: DeliveryRecord) => void
  ) => {
    const started = now();
    runs++;
    try {
      retiredHooks += advice.reportRuntimeDecorations(ports, input);
    } catch (error) {
      failures++;
      throw error;
    } finally {
      record({trigger: 'renderer', runs, failures, retiredHooks, durationMs: now() - started});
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
  return {advice, read, reportRuntimeDecorations: rendererReporter(cssAdvice, now)};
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

type ConfigObserver = (observation: RendererConfigPreparation) => void;
type PreparedConfig = Readonly<{config: configOptions; observation: RendererConfigPreparation}>;

/**
 * The caller must pass the requesting window’s profile. This command does
 * not verify caller identity. Intermediate CSS stays in the main process.
 * Example: bindRendererConfigObserver(report) before deliverRendererConfig('default').
 */
export function createRendererConfigCommand(
  prepare: (profile: string) => PreparedConfig,
  reportFailure: (details: {operation: 'renderer-config-delivery'; category: 'observer-failure'}) => void
) {
  let publish: ConfigObserver | undefined;
  return {
    bindRendererConfigObserver(observer: ConfigObserver) {
      if (publish) throw new Error('Renderer config observer already bound');
      publish = (observation) => {
        try {
          observer(observation);
        } catch {
          // Even reading properties of a thrown plug-in value can throw or disclose private text.
          try {
            reportFailure({operation: 'renderer-config-delivery', category: 'observer-failure'});
          } catch {
            // A second reporting attempt could recurse into the same failed sink.
          }
        }
      };
    },
    deliverRendererConfig(profile: string) {
      if (!publish) throw new Error('Renderer config observer is not bound');
      const {config, observation} = prepare(profile);
      publish(observation);
      return config;
    }
  };
}
