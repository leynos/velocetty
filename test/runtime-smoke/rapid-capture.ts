/**
 * @file Gather parser state, terminal pixels, geometry and runtime samples for a rapid trial.
 * `rapid-run.ts` uses these observations before and after surface recovery so
 * image, parser and renderer evidence describe the same capture. Replay probes
 * provide parser state and screenshots; `liveContexts` adds mounted WebGL data.
 */
import type {ElectronApplication, Page} from 'playwright';
import {liveContexts} from '../replay/contexts';
import {picture} from '../replay/presentation';
import {snapshot} from '../replay/probe';
import type {RapidCapture} from './rapid-observation';

/** Example: readCapture(page) pairs parser state with its screen image. */
export async function readCapture(
  page: Page,
  readState = snapshot
): Promise<RapidCapture<Awaited<ReturnType<typeof snapshot>>>> {
  const state = await readState(page);
  const devicePixelRatio = await page.evaluate(() => window.devicePixelRatio);
  const clip = await page.locator('[data-e2e-restore-terminal="original"] .xterm-screen').boundingBox();
  if (!clip) throw new Error('Original terminal has no visible bounds');
  const image = await picture(page);
  return {state, image, devicePixelRatio, clipOrigin: {x: clip.x, y: clip.y}};
}

/** Example: screenBounds(page) locates the original pane after a tab switch. */
export async function screenBounds(page: Page) {
  const bounds = await page.locator('[data-e2e-restore-terminal="original"] .xterm-screen').boundingBox();
  if (!bounds) throw new Error('Original terminal has no visible bounds');
  return {x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height};
}

/** Example: runtimeSample(app, page) records memory and mounted contexts. */
export async function runtimeSample(app: ElectronApplication, page: Page) {
  const main = await app.evaluate(({app: electron, screen, BrowserWindow}) => {
    const window = BrowserWindow.getAllWindows().at(0);
    return {
      versions: process.versions,
      display: screen.getPrimaryDisplay(),
      viewport: window?.getContentSize() ?? null,
      memory: electron.getAppMetrics().map(({type, memory}) => ({type, workingSetSize: memory.workingSetSize}))
    };
  });
  return {...main, mountedWebGLContexts: await liveContexts(page)};
}
