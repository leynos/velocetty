/**
 * @file Read the same runtime counters as Electron's diagnostics menu.
 * run.ts and recovery.ts record the raster environment alongside memory and context
 * counts to explain divergent captures.
 */
import type {ElectronApplication} from 'playwright';

export type MetadataInput = {rendererUtilsPath: string; lang: string | undefined};

// Keep windows and counters in one main-process evaluation to avoid a torn sample.
export function readElectronMetrics(app: ElectronApplication, input: MetadataInput) {
  return app.evaluate(({app: electron, screen, BrowserWindow}, {rendererUtilsPath, lang}) => {
    const windows = BrowserWindow.getAllWindows();
    const window = windows.at(0);
    if (!window) {
      const error = new Error('No BrowserWindow available for replay metadata');
      error.name = 'ReplayMetadataWindowMissingError';
      throw error;
    }
    const load = process.getBuiltinModule('node:module').createRequire(rendererUtilsPath);
    const metrics: typeof import('../../app/utils/renderer-utils') = load(rendererUtilsPath);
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
  }, input);
}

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
