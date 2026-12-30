/** @file Packaged scenarios for stable root order and overflow cancellation. */
import path from 'node:path';
import {expect} from 'bun:test';
import type {ElectronApplication, Page} from 'playwright';
import {observeSplit, railConfig, verifyDragRegions} from './vertical-tab-reorder-probes';
import {beginDrag, cancelOutside, drag, railSelector, terminalOrder} from './vertical-tab-reorder-gestures';

const isMac = process.platform === 'darwin';
const newTabShortcut = isMac ? 'Meta+T' : 'Control+Shift+T';
const splitShortcut = isMac ? 'Meta+D' : 'Control+Shift+D';
const settingsShortcut = isMac ? 'Meta+,' : 'Control+,';

const createTabs = async (page: Page) => {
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
  return {rail, a, b, c};
};

type Roots = Awaited<ReturnType<typeof createTabs>>;

const selectShortcut = async (page: Page, shortcut: string, uid: string) => {
  // Exercise rail navigation independently of the shell's terminal key handling.
  await page.locator(`${railSelector} [aria-current="page"]`).focus();
  await page.keyboard.press(shortcut);
  await page.locator(`${railSelector} [data-rail-select-uid="${uid}"][aria-current="page"]`).waitFor({timeout: 5000});
};

const verifyNavigation = async (page: Page, {a, b, c}: Roots) => {
  const prefix = isMac ? 'Meta' : 'Control';
  await selectShortcut(page, `${prefix}+1`, c);
  await selectShortcut(page, 'Control+Tab', a);
  await selectShortcut(page, 'Control+Shift+Tab', c);
  await selectShortcut(page, `${prefix}+2`, a);
  await selectShortcut(page, `${prefix}+3`, b);
};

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

const verifySettings = async (page: Page, {a, b, c}: Roots) => {
  const rail = page.locator(railSelector);
  await page.keyboard.press(settingsShortcut);
  await checkSettingsBounds(page);
  const settings = rail.locator('li').last();
  await settings.getByRole('button', {name: 'Close Settings'}).waitFor();
  await drag(page, c, b, 'bottom');
  expect(await terminalOrder(page)).toEqual([a, b, c]);
  expect(await settings.getAttribute('data-terminal-tab-uid')).toBeNull();
  expect(await settings.locator('[aria-current="page"]').count()).toBe(1);
  await drag(page, c, a, 'top');
  expect(await terminalOrder(page)).toEqual([c, a, b]);
  expect(await settings.locator('[aria-current="page"]').count()).toBe(1);
};

const verifyHorizontal = async (page: Page, configPath: string, order: string[]) => {
  await Bun.write(configPath, railConfig(false));
  await page.locator(railSelector).waitFor({state: 'detached', timeout: 10_000});
  const horizontal = page.locator('header nav [data-observed-root]');
  await horizontal.first().waitFor();
  expect(await horizontal.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-observed-root')))).toEqual(
    order
  );
  await Bun.write(configPath, railConfig(true));
  await page.locator(railSelector).waitFor({timeout: 10_000});
  expect(await terminalOrder(page)).toEqual(order);
};

const verifyRemovedTarget = async (page: Page, {a, b, c}: Roots) => {
  await beginDrag(page, c, a, 'top');
  const target = page.locator(`${railSelector} [data-terminal-tab-uid="${a}"]`);
  // Close through the row's own button without releasing the captured pointer.
  await target
    .locator('button')
    .last()
    .evaluate((button) => {
      if (button instanceof HTMLButtonElement) button.click();
    });
  await target.waitFor({state: 'detached', timeout: 5000});
  await page.locator('[data-rail-dragging], [data-rail-drop]').waitFor({state: 'detached', timeout: 5000});
  await page.mouse.up();
  expect(await terminalOrder(page)).toEqual([b, c]);
};

export const exerciseReorder = async (app: ElectronApplication, page: Page, configPath: string) => {
  const roots = await createTabs(page);
  const {rail, a, b, c} = roots;
  await verifyDragRegions(page);
  const checkSplit = await observeSplit(app, page);
  // Reflow can move the seeded marker out of scrollback without losing it.
  await page.setViewportSize({width: 700, height: 550});
  expect(await rail.locator('button[title="Duplicate"]').count()).toBe(3);
  await drag(page, c, a, 'top');
  expect(await terminalOrder(page)).toEqual([c, a, b]);
  expect(await rail.locator('[aria-current="page"]').getAttribute('data-rail-select-uid')).toBe(b);
  await checkSplit();
  await cancelOutside(page, c);
  expect(await terminalOrder(page)).toEqual([c, a, b]);
  await verifyNavigation(page, roots);
  await verifySettings(page, roots);
  await verifyHorizontal(page, configPath, [c, a, b]);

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
  await verifyRemovedTarget(page, roots);
  await page.keyboard.press(newTabShortcut);
  await rail.locator('[data-terminal-tab-uid]').nth(2).waitFor({timeout: 10_000});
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

const dropAfterEdgeScroll = async (page: Page, sourceUid: string, edge: 'top' | 'bottom') => {
  const rail = page.locator(railSelector);
  const list = rail.locator('ul');
  const source = rail.locator(`[data-terminal-tab-uid="${sourceUid}"] button`).first();
  await source.scrollIntoViewIfNeeded();
  const sourceBox = await source.boundingBox();
  const listBox = await list.boundingBox();
  if (!sourceBox || !listBox) throw new Error('Overflow drag geometry unavailable');
  const pointerY = edge === 'top' ? listBox.y + 2 : listBox.y + listBox.height - 2;
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, pointerY, {steps: 4});
  await page.waitForFunction(
    (direction) => {
      const rows = document.querySelector('nav[data-velocetty-vertical-tabs] ul');
      if (!rows) return false;
      return direction === 'top' ? rows.scrollTop === 0 : rows.scrollTop + rows.clientHeight >= rows.scrollHeight - 1;
    },
    edge,
    {timeout: 5000}
  );
  const target = list.locator('[data-terminal-tab-uid]')[edge === 'top' ? 'first' : 'last']();
  await target.waitFor({state: 'visible'});
  await page.waitForFunction(
    ({direction, uid}) => {
      const rows = [...document.querySelectorAll('nav[data-velocetty-vertical-tabs] [data-terminal-tab-uid]')];
      const target = rows.at(direction === 'top' ? 0 : -1);
      return (
        target?.getAttribute('data-terminal-tab-uid') !== uid &&
        target?.getAttribute('data-rail-drop') === (direction === 'top' ? 'before' : 'after')
      );
    },
    {direction: edge, uid: sourceUid},
    {timeout: 5000}
  );
  await page.mouse.up();
  await rail.locator('[data-rail-dragging], [data-rail-drop]').waitFor({state: 'detached'});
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

  await dropAfterEdgeScroll(page, newest, 'top');
  expect(await terminalOrder(page)).toEqual([newest, ...beforeCancel.slice(0, -1)]);
  expect(await rail.locator('li').last().getAttribute('data-terminal-tab-uid')).toBeNull();

  await dropAfterEdgeScroll(page, newest, 'bottom');
  expect(await terminalOrder(page)).toEqual(beforeCancel);
  expect(await rail.locator('li').last().getAttribute('data-terminal-tab-uid')).toBeNull();
};
