/**
 * @file Read the renderer that is active in the synchronized-filmstrip window.
 * This module groups the probe's page-only queries and leaves launch setup in
 * launch.ts; detectRenderer relies on contexts.ts to count live WebGL panes.
 */
import type {Page} from 'playwright';
import {liveContexts} from './contexts';
import type {Renderer} from './filmstrip';

/** Example: detectRenderer(page) returns `dom` when the active pane has rows but no WebGL context. */
export async function detectRenderer(page: Page): Promise<Renderer> {
  const contexts = await liveContexts(page, 'active');
  if (contexts > 0) return 'webgl';
  const rows = await page.locator('.term_active .xterm-rows').count();
  return rows > 0 ? 'dom' : 'canvas';
}
