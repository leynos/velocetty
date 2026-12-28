/** @file Read the same runtime counters as Electron's diagnostics menu. */
import type {ElectronApplication, Page} from 'playwright';
import {readFontOptions} from './probe';
import path from 'node:path';

/** Example: metadata(app) includes the app's context and long-frame counters. */
export function metadata(app: ElectronApplication) {
  return app.evaluate(({app: electron, screen, BrowserWindow}, modulePath) => {
    const load = process.getBuiltinModule('node:module').createRequire(modulePath);
    const metrics: typeof import('../../app/utils/renderer-utils') = load(modulePath);
    return {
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

/** Example: measurePlatformFonts(page) resolves the terminal font stack against representative trace glyphs. */
export async function measurePlatformFonts(page: Page) {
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
