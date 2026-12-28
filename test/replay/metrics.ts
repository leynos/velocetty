/**
 * @file Read the same runtime counters as Electron's diagnostics menu.
 * run.ts and recovery.ts record the raster environment alongside memory and context
 * counts to explain divergent captures.
 */
import type {ElectronApplication, Page} from 'playwright';
import {readFontOptions} from './probe';
import path from 'node:path';
import {z} from 'zod';

/** Example: metadata(app) includes the app's context and long-frame counters. */
export function metadata(app: ElectronApplication) {
  return app.evaluate(({app: electron, screen, BrowserWindow}, modulePath) => {
    const load = process.getBuiltinModule('node:module').createRequire(modulePath);
    const metrics: typeof import('../../app/utils/renderer-utils') = load(modulePath);
    const windows = BrowserWindow.getAllWindows();
    const unownedWebGL = Object.entries(metrics.getRendererTypes()).filter(
      ([id, type]) => type === 'WebGL' && !windows.some((window) => window.sessions.has(id))
    ).length;
    return {
      unownedWebGL,
      versions: process.versions,
      memory: electron.getAppMetrics().map((item) => item.memory.workingSetSize),
      locale: electron.getLocale(),
      lang: process.env.LANG,
      angle: electron.commandLine.getSwitchValue('use-angle'),
      display: screen.getPrimaryDisplay(),
      viewport: BrowserWindow.getAllWindows()[0].getContentSize(),
      gpu: electron.getGPUFeatureStatus(),
      contexts: metrics.getRendererWebGLContextCounts(),
      fallbacks: metrics.getRendererFallbackReasonCounts(),
      timings: metrics.getAggregatedRendererRuntimeMetrics(),
      batching: metrics.getPtyBatchingThresholdMetrics()
    };
  }, path.resolve('dist/app/utils/renderer-utils.js'));
}

/** Example: mountAndRemoveFontSample(page) resolves the terminal font stack against representative trace glyphs. */
export async function mountAndRemoveFontSample(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    await page.evaluate(
      async ({fontFamily, fontSize}) => {
        const sample = document.createElement('span');
        sample.id = 'baud-font-sample';
        sample.textContent = 'READY UTF-8: é🦀';
        Object.assign(sample.style, {position: 'fixed', opacity: '0', fontFamily, fontSize: `${fontSize}px`});
        document.body.append(sample);
        await document.fonts.ready;
      },
      await readFontOptions(page)
    );
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const {root} = await session.send('DOM.getDocument');
    const {nodeId} = await session.send('DOM.querySelector', {nodeId: root.nodeId, selector: '#baud-font-sample'});
    const {fonts} = await session.send('CSS.getPlatformFontsForNode', {nodeId});
    return fonts;
  } finally {
    await page.evaluate(() => document.querySelector('#baud-font-sample')?.remove()).finally(() => session.detach());
  }
}

const sampleFont = z.object({postScriptName: z.literal('BitstreamVeraSans-Roman'), glyphCount: z.literal(15)});
const reference = z.object({
  display: z.object({width: z.literal(640), height: z.literal(480), scaleFactor: z.literal(1)}),
  viewport: z.tuple([z.literal(540), z.literal(380)]),
  angle: z.literal('swiftshader'),
  scale: z.number().refine((scale) => Math.abs(scale - 1.2) <= 0.0001),
  fonts: z.tuple([sampleFont])
});

/** Example: mismatched fallback glyphs invalidate comparison before the first byte is replayed. */
export function verifyVisualEnvironment(environment: unknown) {
  const checked = reference.safeParse(environment);
  if (!checked.success) throw new Error('Unexpected replay environment', {cause: checked.error});
}
