/**
 * @file Check the Settings header against the tab strip in packaged Electron.
 * The settings-tab scenario calls this after opening the panel. Geometry alone
 * cannot detect an overlay that swallows clicks, so inspect each target and the entire rounded file button.
 */
import {expect, type ElectronApplication, type Locator, type Page} from 'playwright/test';

import {observeTerminalResizes} from './settings-terminal-state';

export type SettingsWindowSize = {width: number; height: number};

export const normalSettingsWindowSize: SettingsWindowSize = {width: 1000, height: 800};
export const shortSettingsWindowSize: SettingsWindowSize = {width: 1000, height: 360};

const readViewportSize = (window: Page): Promise<SettingsWindowSize> =>
  window.evaluate(() => ({width: globalThis.innerWidth, height: globalThis.innerHeight}));

/** Resizes a packaged window and returns the renderer's settled viewport. */
export async function resizeSettingsWindow(
  window: Page,
  app: ElectronApplication,
  size: SettingsWindowSize
): Promise<SettingsWindowSize> {
  const previous = await readViewportSize(window);
  await app.evaluate(({BrowserWindow}, requestedSize) => {
    const main = BrowserWindow.getAllWindows().at(0);
    if (!main) throw new Error('The packaged Settings window is unavailable');
    main.setSize(requestedSize.width, requestedSize.height);
  }, size);
  await expect.poll(() => readViewportSize(window), {timeout: 10_000}).not.toEqual(previous);
  return readViewportSize(window);
}

/** Applies and confirms a real Electron page zoom factor. */
export async function readSettingsZoomFactor(app: ElectronApplication): Promise<number> {
  return app.evaluate(({BrowserWindow}) => {
    const main = BrowserWindow.getAllWindows().at(0);
    if (!main) throw new Error('The packaged Settings window is unavailable');
    return main.webContents.getZoomFactor();
  });
}

/** Applies a real Electron page zoom factor and waits for it to take effect. */
export async function setSettingsZoomFactor(app: ElectronApplication, zoomFactor: number): Promise<void> {
  await app.evaluate(({BrowserWindow}, factor) => {
    const main = BrowserWindow.getAllWindows().at(0);
    if (!main) throw new Error('The packaged Settings window is unavailable');
    main.webContents.setZoomFactor(factor);
  }, zoomFactor);
  await expect.poll(() => readSettingsZoomFactor(app), {timeout: 10_000}).toBe(zoomFactor);
}

// The terminal fits 500 ms after a genuine resize. Isolate that work from
// the two tab switches at a fixed viewport, including any delayed refit.
const waitForFit = () => new Promise<void>((resolve) => setTimeout(resolve, 750));

async function compareSettingsGrid(page: Page) {
  await waitForFit();
  const viewport = await readViewportSize(page);
  const stop = await observeTerminalResizes(page);
  let resizes: Awaited<ReturnType<typeof stop>>;
  try {
    await page.locator('header li span[title]').first().click();
    await expectTerminalClearOfTabs(page);
    await waitForFit();
    await openSettingsTab(page);
    await expectSettingsClearOfTabs(page);
    await waitForFit();
    expect(await readViewportSize(page)).toEqual(viewport);
  } finally {
    resizes = await stop();
    expect(resizes).toEqual([]);
    expect(resizes).toEqual([]);
  }
}

/** Checks Settings at fractional zoom, a short height, and the restored size. */
export async function verifySettingsViewportStates(
  window: Page,
  app: ElectronApplication,
  initialViewport: SettingsWindowSize,
  initialZoomFactor: number
): Promise<void> {
  await setSettingsZoomFactor(app, 1.25);
  await expectSettingsClearOfTabs(window);
  await compareSettingsGrid(window);
  await resizeSettingsWindow(window, app, shortSettingsWindowSize);
  await expectSettingsClearOfTabs(window);
  await compareSettingsGrid(window);
  await setSettingsZoomFactor(app, initialZoomFactor);
  const restoredViewport = await resizeSettingsWindow(window, app, normalSettingsWindowSize);
  expect(restoredViewport).toEqual(initialViewport);
  await expectSettingsClearOfTabs(window);
}

/** Opens the Settings tab once its keyboard binding is available. */
export async function openSettingsTab(window: Page): Promise<void> {
  const preferencesShortcut = process.platform === 'darwin' ? 'Meta+,' : 'Control+,';
  const searchInput = window.locator('input[type="search"]');
  await expect
    .poll(
      async () => {
        if ((await searchInput.count()) === 0) {
          await window.keyboard.press(preferencesShortcut);
          return false;
        }
        if (!(await searchInput.evaluate((node) => node === document.activeElement))) {
          await window.keyboard.press(preferencesShortcut);
          return false;
        }
        return true;
      },
      {timeout: 15_000, intervals: [500]}
    )
    .toBe(true);
  await expect(window.locator('header li', {hasText: 'Settings'})).toBeVisible();
}

/** Example: button.evaluate(firstBlockedButtonPoint) returns null for an unobstructed button. */
export function firstBlockedButtonPoint(element: Element) {
  const {left, top, width, height} = element.getBoundingClientRect();
  const scale = window.devicePixelRatio;
  // Let Chromium round a matching box, independently of the panel's clipping
  // and stacking. A mathematical circle disagrees at fractional zoom.
  const outline = document.createElement('div');
  Object.assign(outline.style, {
    position: 'fixed',
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    borderRadius: getComputedStyle(element).borderRadius,
    opacity: '0',
    pointerEvents: 'auto',
    zIndex: '2147483647'
  });
  document.body.append(outline);
  let checked = 0;
  try {
    for (let y = Math.ceil(top * scale - 0.5); y + 0.5 < (top + height) * scale; y++) {
      for (let x = Math.ceil(left * scale - 0.5); x + 0.5 < (left + width) * scale; x++) {
        const px = (x + 0.5) / scale;
        const py = (y + 0.5) / scale;
        const hits = document.elementsFromPoint(px, py);
        if (!hits.includes(outline)) continue;
        checked++;
        const hit = hits.find((node) => node !== outline);
        if (!element.contains(hit ?? null)) return {x: px, y: py};
      }
    }
    if (!checked) throw new Error('Empty button hit target');
    return null;
  } finally {
    outline.remove();
  }
}

/** For example, measureControl(button) checks the centre in viewport coordinates. */
function measureControl(control: Locator) {
  return control.evaluate((element) => {
    const {left, right, top, bottom, width, height} = element.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return {left, right, top, bottom, receivesCentreHit: element.contains(hit)};
  });
}

/** For example, await expectSettingsClearOfTabs(page) after opening Settings. */
export async function expectSettingsClearOfTabs(window: Page) {
  const panel = window.locator('section[aria-label="Settings"]');
  const tabs = window.locator('header nav li span[title]');
  const fileButton = panel.getByRole('button', {name: 'Open config file', exact: true});
  expect(await fileButton.evaluate(firstBlockedButtonPoint)).toBeNull();
  const settingsTab = tabs.filter({hasText: 'Settings'});
  const [stripBottom, panelTop, heading, openFileButton, terminalTabBounds, settingsTabBounds, viewport] =
    await Promise.all([
      window.locator('header nav').evaluate((strip) => strip.getBoundingClientRect().bottom),
      panel.evaluate((element) => element.getBoundingClientRect().top),
      measureControl(panel.locator('h1')),
      measureControl(fileButton),
      measureControl(tabs.first()),
      measureControl(settingsTab),
      window.evaluate(() => ({width: globalThis.innerWidth, height: globalThis.innerHeight}))
    ]);
  // Fractional page zoom or display scale can round the window by one CSS pixel.
  expect(panelTop).toBeGreaterThanOrEqual(stripBottom - 1);
  for (const tab of [terminalTabBounds, settingsTabBounds]) {
    expect(tab.top).toBeGreaterThanOrEqual(0);
    expect(tab.left).toBeGreaterThanOrEqual(0);
    expect(tab.right).toBeLessThanOrEqual(viewport.width);
    expect(tab.bottom).toBeLessThanOrEqual(viewport.height);
    expect(tab.receivesCentreHit).toBe(true);
  }
  for (const control of [heading, openFileButton]) {
    expect(control.top).toBeGreaterThanOrEqual(stripBottom - 1);
    expect(control.left).toBeGreaterThanOrEqual(0);
    expect(control.right).toBeLessThanOrEqual(viewport.width);
    expect(control.bottom).toBeLessThanOrEqual(viewport.height);
    expect(control.receivesCentreHit).toBe(true);
  }
}

// The active terminal and inactive Settings tab share the non-Mac title row.
// Verify the exposed hit targets, since a draggable layer behind the nav is
// insufficient when the nav itself suppresses native window movement.
function measureDragArea(row: Element) {
  const menu = row.querySelector(':scope > div > button')?.getBoundingClientRect();
  const nav = row.querySelector('nav')?.getBoundingClientRect();
  if (!menu || !nav) throw new Error('Missing shared title row controls');
  const start = Math.min(nav.right, menu.right);
  const end = Math.max(menu.left, nav.left);
  const regions = [0.1, 0.5, 0.9].map((fraction) => {
    const hit = document.elementFromPoint(start + fraction * (end - start), menu.top + menu.height / 2);
    return hit && getComputedStyle(hit).getPropertyValue('-webkit-app-region');
  });
  return {width: end - start, regions};
}

async function expectSharedRowDragArea(window: Page) {
  const header = window.locator('header[data-shared-row]');
  const area = await header.evaluate(measureDragArea);
  expect(area.width).toBeGreaterThanOrEqual(96);
  expect(area.regions).toEqual(['drag', 'drag', 'drag']);
  for (const control of await header.locator('li span[title], button').all()) {
    await expect(control).toHaveCSS('-webkit-app-region', 'no-drag');
  }
}

/** Check the first row before the size reader can focus the terminal itself. */
export async function expectTerminalClearOfTabs(window: Page): Promise<void> {
  const screen = window.locator('.xterm-screen').first();
  await expect(screen).toBeInViewport();
  const geometry = await screen.evaluate((node) => {
    const strip = document.querySelector('header nav');
    if (!strip) throw new Error('Expected an open tab strip');
    const {left, top, width} = node.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + 1);
    return {stripBottom: strip.getBoundingClientRect().bottom, top, hitsTerminal: node.contains(hit)};
  });
  expect(geometry.top, JSON.stringify(geometry)).toBeGreaterThanOrEqual(geometry.stripBottom);
  expect(geometry.hitsTerminal).toBe(true);
  const controls = window.locator('header > div button[aria-label], header nav li span[title]');
  for (const control of await controls.all()) {
    const bounds = await measureControl(control);
    expect(bounds.receivesCentreHit).toBe(true);
  }
  if (process.platform !== 'darwin') await expectSharedRowDragArea(window);
  await expect(window.locator('.xterm-helper-textarea').first()).toBeFocused();
}

/** Example: check Settings in fullscreen, then confirm the starting viewport and all hit targets return. */
export async function verifySettingsFullscreen(page: Page, app: ElectronApplication) {
  const initial = await readViewportSize(page);
  const main = await app.browserWindow(page);
  const fullscreen = () => main.evaluate((win) => win.isFullScreen());
  try {
    expect(await fullscreen()).toBe(false);
    await main.evaluate((win) => win.setFullScreen(true));
    await expect.poll(fullscreen).toBe(true);
    // A bare Linux Xvfb display can acknowledge fullscreen without a window manager resizing it.
    if (process.platform !== 'linux') await expect.poll(() => readViewportSize(page)).not.toEqual(initial);
    await expectSettingsClearOfTabs(page);
    await compareSettingsGrid(page);
    await main.evaluate((win) => win.setFullScreen(false));
    await expect.poll(fullscreen).toBe(false);
    await expect.poll(() => readViewportSize(page)).toEqual(initial);
    await expectSettingsClearOfTabs(page);
  } finally {
    await main.dispose();
  }
}
