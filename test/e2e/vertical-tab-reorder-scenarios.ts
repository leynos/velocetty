/** @file Packaged scenarios for stable root order and overflow cancellation. */
import path from 'node:path';
import {expect} from 'bun:test';
import type {Page} from 'playwright';
import {cancelOutside, drag, railSelector, terminalOrder} from './vertical-tab-reorder-gestures';

const isMac = process.platform === 'darwin';
const newTabShortcut = isMac ? 'Meta+T' : 'Control+Shift+T';
const splitShortcut = isMac ? 'Meta+D' : 'Control+Shift+D';
const settingsShortcut = isMac ? 'Meta+,' : 'Control+,';

async function checkSettingsBounds(page: Page) {
  const panel = page.locator('section[aria-label="Settings"]');
  const button = panel.getByRole('button', {name: 'Open config file', exact: true});
  await button.waitFor({state: 'visible'});
  const rail = await page.locator(railSelector).boundingBox();
  if (!rail) throw new Error('Missing vertical tab rail');
  for (const control of [panel.getByRole('heading', {name: 'Settings', exact: true}), button]) {
    const box = await control.boundingBox();
    if (!box) throw new Error('Missing Settings control');
    expect(box.x).toBeGreaterThanOrEqual(rail.x + rail.width - 1);
    expect(
      await control.evaluate((element) => {
        const {left, top, width, height} = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      })
    ).toBe(true);
  }
}

export const exerciseReorder = async (page: Page) => {
  const rail = page.locator(railSelector);
  await rail.waitFor({state: 'visible'});
  await page.keyboard.press(newTabShortcut);
  await rail.locator('li').nth(1).waitFor({state: 'visible', timeout: 10_000});
  await rail.locator('li').nth(1).locator('button').first().click();
  await page.keyboard.press(newTabShortcut);
  await rail.locator('li').nth(2).waitFor({state: 'visible', timeout: 10_000});
  const [a, b, c] = await terminalOrder(page);
  if (!a) throw new Error('First terminal tab missing');
  if (!b) throw new Error('Second terminal tab missing');
  if (!c) throw new Error('Third terminal tab missing');

  await rail.locator(`[data-terminal-tab-uid="${b}"] button`).first().click();
  await page.keyboard.press(splitShortcut);
  await page.locator('.xterm').nth(3).waitFor({state: 'attached'});
  await rail.locator(`[data-terminal-tab-uid="${c}"] button`).first().click();
  await page.keyboard.press(settingsShortcut);
  await checkSettingsBounds(page);
  expect(await rail.locator('li').count()).toBe(4);
  await rail.locator(`[data-terminal-tab-uid="${c}"] button`).first().click();

  const terminals = await page.evaluateHandle(() => [...document.querySelectorAll('.xterm')]);
  await drag(page, c, a, 'top');
  expect(await terminalOrder(page)).toEqual([c, a, b]);
  expect(await rail.locator('li').last().getAttribute('data-terminal-tab-uid')).toBeNull();
  expect(await rail.locator('[aria-current="page"]').getAttribute('data-rail-select-uid')).toBe(c);
  expect(await page.locator('.xterm').count()).toBe(4);
  expect(await terminals.evaluate((nodes) => nodes.length === 4 && nodes.every((node) => node.isConnected))).toBe(true);
  await terminals.dispose();
  await cancelOutside(page, c);
  expect(await terminalOrder(page)).toEqual([c, a, b]);

  const moved = rail.locator(`[data-terminal-tab-uid="${c}"] button`).first();
  await moved.focus();
  await page.keyboard.press('Alt+Shift+ArrowDown');
  expect(await terminalOrder(page)).toEqual([a, c, b]);
  expect(await moved.evaluate((button) => button === document.activeElement)).toBe(true);
  expect(await rail.getByRole('status').textContent()).toContain('position 2 of 3');

  // The last terminal row has an after marker even with Settings below it.
  await drag(page, c, b, 'bottom');
  expect(await terminalOrder(page)).toEqual([a, b, c]);
  expect(await rail.locator('li').last().getAttribute('data-terminal-tab-uid')).toBeNull();
  await page.screenshot({path: path.join('dist', 'tmp', `${process.platform}_vertical_tab_reorder.png`)});
  await exerciseOverflowCancellation(page);
};

const createOverflow = async (page: Page) => {
  const rail = page.locator(railSelector);
  await page.setViewportSize({width: 450, height: 170});
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press(newTabShortcut);
    const newRow = rail.locator('[data-terminal-tab-uid]').nth(index + 3);
    await newRow.waitFor({state: 'visible', timeout: 10_000});
    await newRow.locator('button').first().click();
  }
  expect(await rail.locator('ul').evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
  return rail;
};

const exerciseOverflowCancellation = async (page: Page) => {
  const rail = await createOverflow(page);
  const beforeCancel = await terminalOrder(page);
  const newest = beforeCancel.at(-1);
  if (!newest) throw new Error('Overflow tab missing');
  const source = rail.locator(`[data-terminal-tab-uid="${newest}"] button`).first();
  const box = await source.boundingBox();
  const listBox = await rail.locator('ul').boundingBox();
  if (!box) throw new Error('Overflow row geometry unavailable');
  if (!listBox) throw new Error('Overflow list geometry unavailable');
  const scrollBefore = await rail.locator('ul').evaluate((list) => list.scrollTop);
  expect(scrollBefore).toBeGreaterThan(0);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, listBox.y + 2, {steps: 4});
  await page.waitForFunction(
    (before) => (document.querySelector('nav[data-velocetty-vertical-tabs] ul')?.scrollTop ?? before) < before,
    scrollBefore,
    {timeout: 3000}
  );
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await terminalOrder(page)).toEqual(beforeCancel);
};
