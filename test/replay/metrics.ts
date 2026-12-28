/**
 * @file Read the same runtime counters as Electron's diagnostics menu.
 * run.ts and recovery.ts record the raster environment alongside memory and context
 * counts to explain divergent captures.
 */
import type {ElectronApplication} from 'playwright';

export type MetadataInput = {rendererUtilsPath: string; lang: string | undefined};

type RendererMetrics = typeof import('../../app/utils/renderer-utils');

/** Example: loadRendererMetrics opens the module inside Electron, where its counters live. */
export function loadRendererMetrics(app: ElectronApplication, file: string) {
  return app.evaluateHandle((_, rendererUtilsPath) => {
    const load = process.getBuiltinModule('node:module').createRequire(rendererUtilsPath);
    const metrics: RendererMetrics = load(rendererUtilsPath);
    return metrics;
  }, file);
}

type RendererHandle = Awaited<ReturnType<typeof loadRendererMetrics>>;

// Keep windows and counters in one main-process evaluation to avoid a torn sample.
async function sampleElectronMetrics(app: ElectronApplication, input: MetadataInput, metrics: RendererHandle) {
  return app.evaluate(
    ({app: electron, screen, BrowserWindow}, {metrics, lang}) => {
      const windows = BrowserWindow.getAllWindows();
      const window = windows.at(0);
      if (!window) {
        const error = new Error('No BrowserWindow available for replay metadata');
        error.name = 'ReplayMetadataWindowMissingError';
        throw error;
      }
      return {
        rendererTypes: metrics.getRendererTypes(),
        sessions: windows.flatMap((item) => [...item.sessions.keys()]),
        versions: process.versions,
        memory: electron.getAppMetrics().map((item) => item.memory.workingSetSize),
        locale: electron.getLocale(),
        lang,
        angle: electron.commandLine.getSwitchValue('use-angle'),
        display: screen.getPrimaryDisplay(),
        viewport: window.getContentSize(),
        gpu: electron.getGPUFeatureStatus(),
        contexts: metrics.getRendererWebGLContextCounts(),
        fallbacks: metrics.getRendererFallbackReasonCounts(),
        timings: metrics.getAggregatedRendererRuntimeMetrics(),
        batching: metrics.getPtyBatchingThresholdMetrics()
      };
    },
    {metrics, lang: input.lang}
  );
}

/**
 * Bind one module handle to each launched application. Electron tears down
 * handles on close. Cache the pending load so simultaneous samples share it.
 * Example: createElectronReader(loadRendererMetrics) reads live counters on every call.
 */
export function createElectronReader(load: typeof loadRendererMetrics) {
  const handles = new WeakMap<ElectronApplication, {file: string; opening: ReturnType<typeof load>}>();
  return async (app: ElectronApplication, input: MetadataInput) => {
    let entry = handles.get(app);
    if (!entry || entry.file !== input.rendererUtilsPath) {
      entry = {file: input.rendererUtilsPath, opening: load(app, input.rendererUtilsPath)};
      handles.set(app, entry);
    }
    return sampleElectronMetrics(app, input, await entry.opening);
  };
}

export const readElectronMetrics = createElectronReader(loadRendererMetrics);

/** Example: createMetadataReader(readElectronMetrics) counts WebGL owners from the same sample. */
export function createMetadataReader(read: typeof readElectronMetrics) {
  return async (app: ElectronApplication, input: MetadataInput) => {
    const {rendererTypes, sessions, ...metrics} = await read(app, input);
    const owners = new Set<string>(sessions);
    const unownedWebGL = Object.entries(rendererTypes).filter(
      ([id, type]) => type === 'WebGL' && !owners.has(id)
    ).length;
    return {...metrics, unownedWebGL};
  };
}

export const metadata = createMetadataReader(readElectronMetrics);
