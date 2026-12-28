/** @file Capture the visible terminal during real WebGL context loss and retry. */
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {Page} from 'playwright';
import {waitForCondition} from '../e2e/terminal-restore-probe';
import {liveContexts} from './contexts';

async function prime(page: Page) {
  await page.evaluate(async () => {
    const {term} = globalThis.__baudProbe;
    const lines = Array.from({length: 100}, (_, i) => 'row-' + i);
    await new Promise<void>((done) => term.write(lines.join('\r\n') + '\r\nKEEP', done));
    const {baseY, cursorY} = term.buffer.active;
    term.select(0, baseY + cursorY, 4);
  });
}

async function observe(page: Page) {
  return page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    const {baseY, cursorX, cursorY} = term.buffer.active;
    return {baseY, cursorX, cursorY, selection: term.getSelection()};
  });
}

async function lose(page: Page) {
  await page.evaluate(() => {
    const {term} = globalThis.__baudProbe;
    // SAFETY: Inspect the live add-on without allocating a replacement context.
    const view = term as typeof term & {
      _addonManager: {_addons: {instance: {_renderer?: {_gl?: WebGL2RenderingContext}}}[]};
    };
    const gl = view._addonManager._addons
      .map(({instance}) => instance._renderer?._gl)
      .find((context) => context instanceof WebGL2RenderingContext);
    const extension = gl?.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('Missing WebGL context-loss extension');
    extension.loseContext();
  });
}

async function waitForWebGL(page: Page) {
  await waitForCondition(async () => (await liveContexts(page)) === 1, 20_000, 'Expected one live WebGL context');
}

/** Example: exerciseLoss(page, output) saves three fallback captures and cursor states. */
export async function exerciseLoss(page: Page, destination: string) {
  await waitForWebGL(page);
  await prime(page);
  const before = await observe(page);
  assert.equal(before.selection, 'KEEP');
  assert.ok(before.baseY > 0);
  const records = [];
  for (let iteration = 0; iteration < 3; iteration += 1) {
    await lose(page);
    await page.locator('.xterm-rows').first().waitFor({state: 'attached', timeout: 10_000});
    const during = await observe(page);
    assert.deepEqual(during, before);
    await page
      .locator('.xterm-screen')
      .first()
      .screenshot({path: path.join(destination, 'fallback-' + iteration + '.png')});
    await waitForWebGL(page);
    const after = await observe(page);
    assert.deepEqual(after, before);
    records.push({before, during, after});
  }
  await writeFile(path.join(destination, 'loss.json'), JSON.stringify(records));
}
