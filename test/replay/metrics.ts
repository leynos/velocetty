/**
 * @file Read the same runtime counters as Electron's diagnostics menu.
 * run.ts and recovery.ts record the raster environment alongside memory and context
 * counts to explain divergent captures.
 */
import type {ElectronApplication} from 'playwright';
import {z} from 'zod';

export type MetadataInput = {rendererUtilsPath: string; lang: string | undefined};

/** Example: metadata(app, {rendererUtilsPath, lang}) records explicit runtime inputs. */
export function metadata(app: ElectronApplication, input: MetadataInput) {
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
    const unownedWebGL = Object.entries(metrics.getRendererTypes()).filter(
      ([id, type]) => type === 'WebGL' && !windows.some((window) => window.sessions.has(id))
    ).length;
    return {
      unownedWebGL,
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

const sampleFont = z.object({postScriptName: z.literal('BitstreamVeraSans-Roman'), glyphCount: z.literal(15)});
export const referenceVisualEnvironment = z.object({
  display: z.object({width: z.literal(640), height: z.literal(480), scaleFactor: z.literal(1)}),
  viewport: z.tuple([z.literal(540), z.literal(380)]),
  angle: z.literal('swiftshader'),
  scale: z.number().refine((scale) => Math.abs(scale - 1.2) <= 0.0001),
  fonts: z.tuple([sampleFont])
});

/** Example: mismatched fallback glyphs invalidate comparison before the first byte is replayed. */
export function verifyVisualEnvironment(environment: unknown, reference: z.ZodType = referenceVisualEnvironment) {
  const checked = reference.safeParse(environment);
  if (!checked.success) throw new Error('Unexpected replay environment', {cause: checked.error});
}
