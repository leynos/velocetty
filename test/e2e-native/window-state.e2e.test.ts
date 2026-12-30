/**
 * @file Observe packaged app chrome through native focus and fullscreen changes.
 *
 * Run with RUN_E2E=1 after the packaged E2E preparation step. Evidence contains
 * only masked app-header crops and geometry, never a desktop or terminal image.
 */
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {expect, test} from 'bun:test';
import {_electron, type ElectronApplication, type Page} from 'playwright';

import {createIsolatedE2EEnvironment, resolveLaunchConfig, waitForRendererReady} from '../e2e/electron-e2e-helpers';

const evidenceDir = path.resolve('test-results/native-chrome');
const stateTimeoutMs = 15_000;
const sampleIntervalMs = 100;
type WindowState = 'focused' | 'blurred' | 'fullscreen' | 'restored';
type Observation = {
  state: WindowState | 'failed';
  focused: boolean;
  fullscreen: boolean;
  viewport: {width: number; height: number};
  header: {x: number; y: number; width: number; height: number};
  tabs: {x: number; y: number; width: number; height: number; labelVisible: boolean; hasBorder: boolean}[];
  sha256?: string;
};

/** Wait for the real BrowserWindow state instead of assuming an API call took effect. */
async function waitForState(label: string, read: () => Promise<boolean>) {
  const deadline = Date.now() + stateTimeoutMs;
  while (Date.now() < deadline) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, sampleIntervalMs));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** Measure the app-owned chrome without reading tab titles or shell output. */
async function measure(page: Page) {
  return page.evaluate(() => {
    // Let Chromium resolve colour syntax without ever rasterizing a shell title.
    const swatch = document.createElement('canvas').getContext('2d');
    if (!swatch) throw new Error('Cannot sample tab text colour');
    const hasVisibleInk = (element: Element) => {
      swatch.clearRect(0, 0, 1, 1);
      swatch.fillStyle = getComputedStyle(element).webkitTextFillColor;
      swatch.fillRect(0, 0, 1, 1);
      return swatch.getImageData(0, 0, 1, 1).data[3] > 0;
    };
    const isLabelVisible = (label: Element | null) => {
      if (!label?.checkVisibility({opacityProperty: true, visibilityProperty: true})) return false;
      const {width, height} = label.getBoundingClientRect();
      return Math.min(width, height) > 0 && hasVisibleInk(label);
    };
    const element = document.querySelector('header');
    if (!element) throw new Error('Missing app header');
    const header = element.getBoundingClientRect();
    return {
      viewport: {width: innerWidth, height: innerHeight},
      header: {x: header.x, y: header.y, width: header.width, height: header.height},
      tabs: [...document.querySelectorAll('header li')].map((tab) => {
        const {x, y, width, height} = tab.getBoundingClientRect();
        const label = tab.querySelector('span[title]');
        const labelVisible = isLabelVisible(label);
        return {
          x,
          y,
          width,
          height,
          labelVisible,
          hasBorder: Number(getComputedStyle(tab).borderBottomWidth.replace('px', '')) > 0
        };
      })
    };
  });
}

/** Check the centre of each title before applying the privacy masks. */
async function assertUncoveredTitles(page: Page) {
  const visible = await page.locator('header li span[title]').evaluateAll((labels) =>
    labels.map((label) => {
      const {x, y, width, height} = label.getBoundingClientRect();
      const target = document.elementFromPoint(x + width / 2, y + height / 2);
      if (!label.contains(target)) return false;
      for (let node: Element | null = label; node; node = node.parentElement) {
        if (getComputedStyle(node).maskImage !== 'none') return false;
      }
      return true;
    })
  );
  expect(visible).toEqual([true, true]);
}

/** Retain only the app header; mask shell-derived titles before encoding PNG. */
async function capture(page: Page, app: ElectronApplication, state: WindowState | 'failed'): Promise<Observation> {
  const window = await app.browserWindow(page);
  const [focused, fullscreen, geometry] = await Promise.all([
    window.evaluate((browserWindow) => browserWindow.isFocused()),
    window.evaluate((browserWindow) => browserWindow.isFullScreen()),
    measure(page)
  ]);
  if (state !== 'failed') await assertUncoveredTitles(page);
  const chromeBottom = Math.max(
    geometry.header.y + geometry.header.height,
    ...geometry.tabs.map(({y, height}) => y + height)
  );
  const image = await page.screenshot({
    clip: {
      x: 0,
      y: 0,
      width: geometry.viewport.width,
      height: Math.min(geometry.viewport.height, Math.ceil(chromeBottom))
    },
    mask: [page.locator('header li span[title]')],
    maskColor: '#202020',
    animations: 'disabled'
  });
  await fs.writeFile(path.join(evidenceDir, `${state}.png`), image);
  return {...geometry, state, focused, fullscreen, sha256: createHash('sha256').update(image).digest('hex')};
}

type Profile = Awaited<ReturnType<typeof createIsolatedE2EEnvironment>>;
type Probe = {app: ElectronApplication; page: Page; window: Awaited<ReturnType<ElectronApplication['browserWindow']>>};
type Evidence = {stage: WindowState | 'launch'; observations: Observation[]};

/** Start the packaged renderer with a disposable profile. */
async function launchPackagedApp(isolated: Profile) {
  const {pathToBinary, launchArgs} = resolveLaunchConfig();
  await fs.access(pathToBinary);
  // This packaged test uses the E2E entry point. The development flag avoids
  // production CLI and SSH setup while retaining the real packaged renderer.
  return _electron.launch({
    executablePath: pathToBinary,
    args: [
      ...launchArgs,
      `--user-data-dir=${path.join(isolated.tempHome, 'profile')}`,
      '--disable-background-networking'
    ],
    env: {...isolated.env, ELECTRON_IS_DEV: '1', RUN_E2E: '1'},
    cwd: isolated.tempHome,
    timeout: 40_000
  });
}

/** Verify the configured startup size before measuring native state changes. */
async function prepareWindow(app: ElectronApplication, page: Page): Promise<Probe> {
  await waitForRendererReady(page, 25_000);
  const window = await app.browserWindow(page);
  await waitForState('900 by 600 native window', () =>
    window.evaluate((browserWindow) => {
      const [width, height] = browserWindow.getSize();
      return width === 900 && height === 600;
    })
  );
  await window.evaluate((browserWindow) => browserWindow.focus());
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+T' : 'Control+Shift+T');
  await waitForState('two tabs', async () => (await page.locator('header li').count()) === 2);
  return {app, page, window};
}

/** Capture the main window while a separate native window holds focus. */
async function observeBlur({app, page, window}: Probe, evidence: Evidence) {
  const helper = await app.evaluateHandle(({BrowserWindow}) => {
    const browserWindow = new BrowserWindow({
      width: 160,
      height: 100,
      show: false,
      webPreferences: {contextIsolation: true, sandbox: true, nodeIntegration: false}
    });
    browserWindow.show();
    browserWindow.focus();
    return browserWindow;
  });
  try {
    await waitForState('helper focus and main window blur', async () => {
      const [mainFocused, helperFocused] = await Promise.all([
        window.evaluate((browserWindow) => browserWindow.isFocused()),
        helper.evaluate((browserWindow) => browserWindow.isFocused())
      ]);
      return !mainFocused && helperFocused;
    });
    evidence.observations.push(await capture(page, app, 'blurred'));
  } finally {
    await helper.evaluate((browserWindow) => browserWindow.destroy()).catch(() => {});
    await helper.dispose();
  }
}

/**
 * macOS delivers the fullscreen event after the native viewport changes.
 * Wait for the tabs to release or reclaim the traffic-light inset too.
 */
async function waitForMacTabs(page: Page, fullscreen: boolean) {
  if (process.platform !== 'darwin') return;
  await waitForState('macOS tab strip inset', async () => {
    const {tabs} = await measure(page);
    const first = tabs.at(0);
    if (!first) return false;
    return fullscreen ? Math.abs(first.x) <= 1 : Math.abs(first.x - 77) <= 1;
  });
}

/** Keep the narrowed page reference available throughout the viewport poll. */
async function observeFullscreen({app, page, window}: Probe, normalViewport: Observation['viewport']) {
  await window.evaluate((browserWindow) => {
    browserWindow.focus();
    browserWindow.setFullScreen(true);
  });
  await waitForState('native fullscreen', () => window.evaluate((browserWindow) => browserWindow.isFullScreen()));
  await waitForState('main window focus in fullscreen', () =>
    window.evaluate((browserWindow) => browserWindow.isFocused())
  );

  // Xvfb has no window manager to resize the viewport on fullscreen; native
  // runners must prove that the visible app area actually changed.
  if (process.platform !== 'linux') {
    await waitForState('fullscreen viewport change', async () => {
      const viewport = await page.evaluate(() => ({width: innerWidth, height: innerHeight}));
      return viewport.width !== normalViewport.width || viewport.height !== normalViewport.height;
    });
  }
  await waitForMacTabs(page, true);
  return capture(page, app, 'fullscreen');
}

/** Wait for native state, focus and viewport to recover before the last measurement. */
async function observeRestore({app, page, window}: Probe, normalViewport: Observation['viewport']) {
  await window.evaluate((browserWindow) => browserWindow.setFullScreen(false));
  await waitForState('native fullscreen exit', async () => {
    const [fullscreen, viewport] = await Promise.all([
      window.evaluate((browserWindow) => browserWindow.isFullScreen()),
      page.evaluate(() => ({width: innerWidth, height: innerHeight}))
    ]);
    return !fullscreen && viewport.width === normalViewport.width && viewport.height === normalViewport.height;
  });
  await waitForState('main window focus after restore', () =>
    window.evaluate((browserWindow) => browserWindow.isFocused())
  );
  await waitForMacTabs(page, false);
  return capture(page, app, 'restored');
}

/** A visible SVG box can still contain a fully transparent masked symbol. */
async function assertMaximizeGlyph({page, window}: Probe) {
  if (process.platform === 'darwin') return;
  const icon = page.locator('header button svg').filter({has: page.locator('use[*|href$="#maximize-window"]')});
  const box = await icon.boundingBox();
  if (!box) throw new Error('Maximize button is missing');
  const {ink, png} = await window.evaluate(async (browser, rect) => {
    // DOM bounds use CSS pixels. Electron captures in device-independent pixels.
    const contents = browser.webContents;
    const zoom = contents.getZoomFactor();
    const frame = await contents.capturePage({
      x: Math.round(rect.x * zoom),
      y: Math.round(rect.y * zoom),
      width: Math.round(rect.width * zoom),
      height: Math.round(rect.height * zoom)
    });
    const image = frame.resize({width: 40, height: 34});
    const {width, height} = image.getSize();
    const pixels = image.toBitmap();
    // Compare the outline with its hollow centre, excluding the window border.
    const x = Math.floor(width / 2);
    const y = Math.floor(height / 2);
    const centre = pixels[4 * (y * width + x)];
    let count = 0;
    for (let row = y - 8; row < y + 8; row++) {
      for (let col = x - 8; col < x + 8; col++) {
        if (pixels[4 * (row * width + col)] - centre >= 32) count++;
      }
    }
    return {ink: count, png: image.toPNG().toString('base64')};
  }, box);
  await fs.writeFile(path.join(evidenceDir, 'maximize.png'), Buffer.from(png, 'base64'));
  // A one-pixel 10 × 10 outline has 36 pixels. Allow for display scaling.
  expect(ink).toBeGreaterThanOrEqual(20);
}

async function observeStates(probe: Probe, evidence: Evidence) {
  const {page, app, window} = probe;
  evidence.stage = 'focused';
  await waitForState('main window focus', () => window.evaluate((browserWindow) => browserWindow.isFocused()));
  const focused = await capture(page, app, 'focused');
  evidence.observations.push(focused);
  await assertMaximizeGlyph(probe);
  evidence.stage = 'blurred';
  await observeBlur(probe, evidence);
  evidence.stage = 'fullscreen';
  evidence.observations.push(await observeFullscreen(probe, focused.viewport));
  evidence.stage = 'restored';
  evidence.observations.push(await observeRestore(probe, focused.viewport));
  await assertMaximizeGlyph(probe);
}

function assertChrome(observations: Observation[]) {
  // The second tab remains active across focus and fullscreen changes.
  // Check rendered styles directly because title text is masked in the PNGs.
  for (const {tabs} of observations) {
    expect(tabs.map(({labelVisible}) => labelVisible)).toEqual([true, true]);
    expect(tabs.map(({hasBorder}) => hasBorder)).toEqual([true, false]);
  }
  expect(observations.map(({state, focused, fullscreen}) => ({state, focused, fullscreen}))).toEqual([
    {state: 'focused', focused: true, fullscreen: false},
    {state: 'blurred', focused: false, fullscreen: false},
    {state: 'fullscreen', focused: true, fullscreen: true},
    {state: 'restored', focused: true, fullscreen: false}
  ]);
  expect(
    observations.every(
      ({header, tabs, viewport}) =>
        header.height > 0 &&
        tabs.length === 2 &&
        tabs.every(({x, width, height}) => x >= 0 && width > 0 && height > 0 && x + width <= viewport.width + 1)
    )
  ).toBe(true);
}

async function recordFailure(page: Page, app: ElectronApplication, evidence: Evidence) {
  try {
    evidence.observations.push(await capture(page, app, 'failed'));
  } catch {
    // A closed renderer still leaves the completed state evidence below.
  }
}

async function saveEvidence(evidence: Evidence) {
  await fs.writeFile(
    path.join(evidenceDir, 'observations.json'),
    JSON.stringify({platform: process.platform, ...evidence}, null, 2)
  );
}

test.skipIf(process.env.RUN_E2E !== '1')(
  'packaged native chrome follows focus and fullscreen state',
  async () => {
    await fs.mkdir(evidenceDir, {recursive: true});

    const isolated = await createIsolatedE2EEnvironment();
    const evidence: Evidence = {stage: 'launch', observations: []};
    let app: ElectronApplication | undefined;
    let page: Page | undefined;
    try {
      await isolated.seedFile({
        configDir: isolated.velocettyConfigDir,
        fileName: 'config.json5',
        contents: JSON.stringify({config: {windowSize: [900, 600]}})
      });
      app = await launchPackagedApp(isolated);
      page = await app.firstWindow({timeout: 20_000});
      const probe = await prepareWindow(app, page);
      await observeStates(probe, evidence);
      assertChrome(evidence.observations);
    } catch (error) {
      if (page && app) await recordFailure(page, app, evidence);
      throw error;
    } finally {
      try {
        await saveEvidence(evidence);
      } finally {
        await app?.close().catch(() => {});
        await isolated.cleanup();
      }
    }
  },
  120_000
);
