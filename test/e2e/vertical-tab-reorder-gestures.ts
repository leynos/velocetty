/** @file Pointer gesture fixtures for packaged vertical-tab reorder tests. */
import path from 'node:path';
import {expect} from 'bun:test';
import type {Page} from 'playwright';

export const railSelector = 'nav[data-velocetty-vertical-tabs]';

export const terminalOrder = (page: Page) =>
  page
    .locator(`${railSelector} [data-terminal-tab-uid]`)
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-terminal-tab-uid')));

export const beginDrag = async (page: Page, sourceUid: string, targetUid: string, edge: 'top' | 'bottom') => {
  const source = page.locator(`${railSelector} [data-terminal-tab-uid="${sourceUid}"] button`).first();
  const target = page.locator(`${railSelector} [data-terminal-tab-uid="${targetUid}"]`);
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  if (!sourceBox || !targetBox) throw new Error('Rail row geometry unavailable');
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + (edge === 'top' ? 2 : targetBox.height - 2), {
    steps: 5
  });
  expect(await source.locator('..').getAttribute('data-rail-dragging')).toBe('');
  expect(await target.getAttribute('data-rail-drop')).toBe(edge === 'top' ? 'before' : 'after');
};

export const drag = async (...args: Parameters<typeof beginDrag>) => {
  await beginDrag(...args);
  const [page] = args;
  await page.screenshot({path: path.join('dist', 'tmp', `${process.platform}_vertical_tab_drag.png`)});
  await page.mouse.up();
};

export const cancelOutside = async (page: Page, sourceUid: string) => {
  const rail = page.locator(railSelector);
  const sourceBox = await rail.locator(`[data-terminal-tab-uid="${sourceUid}"] button`).first().boundingBox();
  const railBox = await rail.boundingBox();
  if (!sourceBox) throw new Error('Source geometry unavailable for outside cancellation');
  if (!railBox) throw new Error('Rail geometry unavailable for outside cancellation');
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(railBox.x + railBox.width + 30, sourceBox.y + sourceBox.height / 2, {steps: 5});
  await page.mouse.up();
};
