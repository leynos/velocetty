/** @file Measure a single Linux application launch. Example: bun test/replay/hidpi/run.ts "$REPORT" default canvas */
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {ElectronApplication, Page} from 'playwright';
import xterm from '../../../node_modules/xterm/package.json';
import {configuration, launch, type Configuration} from './launch';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {fingerprint} from '../compare';
import {snapshot} from '../probe';
import {deliver, prepare, waitForFit} from '../pty';
import {localPtyFiles} from '../pty-files';
import {inspectPane, inspectWindow, observeWayland} from './display';
import {assertGrid, geometry, grid} from './grid';
import {compareText} from './surface';
import {controlDecision, changedPixels, decode, digest, hasImageTile, negativeControl} from './raster';

const config = configuration(process.argv.slice(2), process.env);
const {directory} = config;
const lookup = async (id: number) => {
  const result = await promisify(execFile)('xprop', ['-id', String(id), '_NET_WM_PID'], {timeout: 3000});
  return result.stdout;
};
const save = (name: string, data: Buffer | string) => writeFile(path.join(directory, name), data, {flag: 'wx'});
const saveJson = (name: string, data: unknown) => save(name, JSON.stringify(data, null, 2));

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
      return hasImageTile(await decode(app, png));
    },
    10_000,
    'Missing presented SIXEL tile'
  );
  const pictures = [];
  for (let index = 0; index < 3; index++) {
    const picture = await captureFrame(app, page);
    await save(`app-${index}.png`, picture);
    pictures.push(picture);
  }
  const first = await decode(app, pictures[0]);
  const deviations = [];
  for (const picture of pictures.slice(1)) deviations.push(changedPixels(first, await decode(app, picture)));
  return {first, deviations, hashes: pictures.map((picture) => digest(picture))};
}

async function hostCapture(app: ElectronApplication) {
  if (!config.hostCapture) return null;
  // Target only this disposable window when capturing from the host.
  const title = `Velocetty-HiDPI-${app.process().pid}`;
  await app.evaluate(({BrowserWindow}, label) => BrowserWindow.getAllWindows()[0].setTitle(label), title);
  await saveJson('ready.json', {pid: app.process().pid, title, logical: [800, 400]});
  const file = Bun.file(path.join(directory, 'host.png'));
  await waitForCondition(() => file.exists(), 90_000, 'Host capture timed out');
  const png = await readFile(path.join(directory, 'host.png'));
  const {width, height} = await decode(app, png);
  return {width, height, sha256: digest(png)};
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
  if (!raw.equals(grid))
    throw new Error(`Unexpected PTY delivery: received ${raw.length} bytes (${digest(raw)}), expected ${grid.length}`);
  await saveJson('cells.json', state);
  const {cells} = fingerprint(state, '');
  return cells;
}

async function measure(app: ElectronApplication, home: string) {
  const protocol = observeWayland(app.process().stderr);
  try {
    const page = await app.firstWindow();
    await prepareGrid(app, page, home);
    const {first, deviations, hashes} = await frames(app, page);
    const cells = await checkGrid(page);
    const pane = await inspectPane(page);
    const window = await inspectWindow(app, protocol, lookup);
    let textSurface = null;
    if (config.reference) {
      if (window.scaleFactor !== 2) throw new Error('The enlargement control requires a 2× trial');
      const {image, png} = await negativeControl(app, config.reference, {
        cells,
        renderer: pane.renderer,
        zoom: window.zoom
      });
      await save('enlarged.png', png);
      textSurface = compareText(first, image, pane);
    }
    const report = buildReport({
      config,
      window,
      pane,
      cells,
      first,
      hashes,
      deviations,
      textSurface,
      host: await hostCapture(app)
    });
    await saveJson('report.json', report);
    console.log(JSON.stringify(report));
    if (report.control && !report.control.rejected) throw new Error('The raster oracle accepted a bitmap enlargement');
  } finally {
    protocol.dispose();
  }
}

type Observations = {
  config: Configuration;
  window: Awaited<ReturnType<typeof inspectWindow>>;
  pane: Awaited<ReturnType<typeof inspectPane>>;
  cells: string;
  first: {width: number; height: number};
  hashes: string[];
  deviations: number[];
  textSurface: ReturnType<typeof compareText> | null;
  host: Awaited<ReturnType<typeof hostCapture>>;
};

function buildReport({
  config: {backend, renderer, args},
  window,
  pane,
  cells,
  first,
  hashes,
  deviations,
  textSurface,
  host
}: Observations) {
  return {
    requested: {backend, renderer, args},
    workspaceXterm: xterm.version,
    window,
    pane,
    fixture: {geometry, sha256: digest(grid)},
    cells,
    physical: {width: first.width, height: first.height},
    frames: hashes,
    deviations,
    textSurface,
    ...controlDecision(deviations, textSurface?.changed ?? null, textSurface?.mixed),
    host
  };
}

await mkdir(directory);
await launch(config, measure);
