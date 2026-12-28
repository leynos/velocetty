/** @file Measure the disposable terminal through browser queries and injected evidence storage. */
import {terminalFont} from './decision';
import type {Configuration} from './launch';
import type {ElectronApplication, Page} from 'playwright';
import {mountMeasureAndRemoveFontSample} from '../browser-fonts';
import {verifyDelivery, buildReport} from './report';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {fingerprint} from '../compare';
import {snapshot} from '../probe';
import {deliver, prepare, waitForFit} from '../pty';
import {localPtyFiles} from '../pty-files';
import {inspectPane, inspectWindow, observeWayland} from './display';
import {assertGrid, geometry, grid} from './grid';
import {compareText} from './surface';
import {decodeInApp, negativeControl} from './codec';
import {changedPixels, digest, hasImageTile} from './raster';

async function paint(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function captureFrame(app: ElectronApplication, page: Page) {
  await paint(page);
  // CDP page screenshots normalize the Linux renderer's historical 1.2 zoom.
  const encoded = await app.evaluate(async ({BrowserWindow}) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    return image.toPNG({scaleFactor: Math.max(...image.getScaleFactors())}).toString('base64');
  });
  return Buffer.from(encoded, 'base64');
}

async function frames(app: ElectronApplication, page: Page) {
  // The SIXEL layer may reach the compositor after the text parser callback.
  await waitForCondition(
    async () => {
      const png = await captureFrame(app, page);
      return hasImageTile(await decodeInApp(app, png));
    },
    10_000,
    'Missing presented SIXEL tile'
  );
  const pictures = [];
  for (let index = 0; index < 3; index++) {
    const picture = await captureFrame(app, page);
    pictures.push(picture);
  }
  const first = await decodeInApp(app, pictures[0]);
  const deviations = [];
  for (const picture of pictures.slice(1)) deviations.push(changedPixels(first, await decodeInApp(app, picture)));
  return {first, pictures, deviations, hashes: pictures.map((picture) => digest(picture))};
}

async function prepareGrid(app: ElectronApplication, page: Page, home: string) {
  await prepare(page, home, null, localPtyFiles);
  // Wait for the debounced application fit after an actual viewport change.
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(801, 400);
    win.setContentSize(800, 400);
  });
  await waitForCondition(() => page.evaluate(() => globalThis.__baudProbe.term.cols > 12), 10_000, 'Missing fit');
  await waitForFit(page);
  const resizeToast = page.getByTestId('notification-indicator').filter({hasText: /^\d+x\d+$/});
  const faded = () => resizeToast.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).opacity === '0'));
  await paint(page);
  await waitForCondition(faded, 8000, 'Resize notification remains visible');
  await page.evaluate(({columns, rows}) => {
    const {term} = globalThis.__baudProbe;
    term.resize(columns, rows);
    term.reset();
    globalThis.__baudProbe.writes.length = 0;
  }, geometry);
  await paint(page);
  await waitForCondition(faded, 8000, 'Resize notification remains visible');
  await deliver(page, home, grid, {offset: grid.length, io: localPtyFiles});
}

async function checkGrid(page: Page) {
  const state = await snapshot(page);
  if (state.columns !== geometry.columns || state.rows !== geometry.rows)
    throw new Error('Grid resized during capture');
  assertGrid(state.lines);
  const raw = Buffer.from(state.writes.map((entry) => entry.data).join(''));
  verifyDelivery(raw);
  return {state, cells: fingerprint(state, '').cells};
}

type Ports = {
  lookup(id: number): Promise<string>;
  save(name: string, data: Buffer | string): Promise<void>;
  loadReference(directory: string): Promise<{info: unknown; bytes: Buffer}>;
  requestHostCapture(app: ElectronApplication): Promise<{width: number; height: number; sha256: string} | null>;
  xtermVersion: string;
};

/** Example: measure(app, home, config, ports) returns only after the report is persisted. */
export async function measure(app: ElectronApplication, home: string, config: Configuration, ports: Ports) {
  const {save, lookup, loadReference, requestHostCapture, xtermVersion} = ports;
  const saveJson = (name: string, data: unknown) => save(name, JSON.stringify(data, null, 2));
  const protocol = observeWayland(app.process().stderr);
  try {
    const page = await app.firstWindow();
    await prepareGrid(app, page, home);
    const {first, pictures, deviations, hashes} = await frames(app, page);
    const {state, cells} = await checkGrid(page);
    await Promise.all(pictures.map((picture, index) => save(`app-${index}.png`, picture)));
    await saveJson('cells.json', state);
    await saveJson('fonts.json', await mountMeasureAndRemoveFontSample(page));
    const pane = await inspectPane(page);
    const window = await inspectWindow(app, protocol, lookup);
    let textSurface = null;
    if (config.reference) {
      if (window.scaleFactor !== 2) throw new Error('The enlargement control requires a 2× trial');
      const {info, bytes} = await loadReference(config.reference);
      const {image, png} = await negativeControl(app, info, bytes, {
        cells,
        font: terminalFont.parse(pane.font),
        renderer: pane.renderer,
        zoom: window.zoom
      });
      await save('enlarged.png', png);
      textSurface = compareText(first, image, pane);
    }
    const report = buildReport({
      xtermVersion,
      config,
      window,
      pane,
      cells,
      first,
      hashes,
      deviations,
      textSurface,
      host: await requestHostCapture(app)
    });
    await saveJson('report.json', report);
    return report;
  } finally {
    protocol.dispose();
  }
}
