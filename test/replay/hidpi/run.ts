/** @file Measure a single Linux application launch. Example: bun test/replay/hidpi/run.ts "$REPORT" default canvas */
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron, type ElectronApplication, type Page} from 'playwright';
import xterm from '../../../node_modules/xterm/package.json';
import {createIsolatedE2EEnvironment} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {fingerprint} from '../compare';
import {snapshot} from '../probe';
import {deliver, prepare, waitForFit} from '../pty';
import {inspectPane, inspectWindow, observeWayland} from './display';
import {assertGrid, geometry, grid} from './grid';
import {changedPixels, decode, digest, hasImageTile, negativeControl} from './raster';

const [directory, backend, renderer] = process.argv.slice(2);
if (!directory || !['default', 'x11', 'wayland'].includes(backend) || !['canvas', 'webgl'].includes(renderer))
  throw new Error('Expected a new evidence folder, default|x11|wayland and canvas|webgl');
const binary = process.env.HIDPI_EXECUTABLE;
const scale = process.env.HIDPI_FORCE_SCALE;
if (scale && scale !== '1' && scale !== '2') throw new Error('Only synthetic 1× and 2× controls are supported');
const args = [
  ...(backend === 'default' ? [] : [`--ozone-platform=${backend}`]),
  ...(scale ? [`--force-device-scale-factor=${scale}`] : []),
  ...(process.env.HIDPI_SWIFTSHADER === '1' ? ['--use-angle=swiftshader'] : []),
  ...(binary ? [] : ['dist/app/e2e-entry.mjs'])
];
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
  if (process.env.HIDPI_HOST_CAPTURE !== '1') return null;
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
  await prepare(page, home);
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
  await deliver(page, home, grid, grid.length);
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
  const protocol = observeWayland(app);
  const page = await app.firstWindow();
  await prepareGrid(app, page, home);
  const {first, deviations, hashes} = await frames(app, page);
  const cells = await checkGrid(page);
  const pane = await inspectPane(page);
  const window = await inspectWindow(app, protocol);
  const tolerance = Math.max(...deviations);
  let control = null;
  if (process.env.HIDPI_REFERENCE_1X) {
    if (window.scaleFactor !== 2) throw new Error('The enlargement control requires a 2× trial');
    const {image, png} = await negativeControl(app, process.env.HIDPI_REFERENCE_1X, {
      cells,
      renderer: pane.renderer,
      zoom: window.zoom
    });
    await save('enlarged.png', png);
    const changed = changedPixels(first, image);
    control = {changed, rejected: changed > tolerance};
  }
  const report = {
    requested: {backend, renderer, args},
    workspaceXterm: xterm.version,
    window,
    pane,
    fixture: {geometry, sha256: digest(grid)},
    cells,
    physical: {width: first.width, height: first.height},
    frames: hashes,
    deviations,
    tolerance,
    control,
    host: await hostCapture(app)
  };
  await saveJson('report.json', report);
  console.log(JSON.stringify(report));
  if (control && !control.rejected) throw new Error('The raster oracle accepted a bitmap enlargement');
}

await mkdir(directory);
const profile = await createIsolatedE2EEnvironment();
try {
  await profile.seedFile({
    configDir: profile.velocettyConfigDir,
    fileName: 'config.json5',
    contents: JSON.stringify({
      config: {
        shell: '/bin/bash',
        shellArgs: ['--noprofile', '--norc'],
        fontFamily: 'DejaVu Sans Mono',
        fontSize: 14,
        imageSupport: true,
        webGLRenderer: renderer === 'webgl',
        webGLRendererMaxContexts: 1
      },
      plugins: [],
      localPlugins: []
    })
  });
  const app = await _electron.launch({
    executablePath: path.resolve(binary ?? 'node_modules/electron/dist/electron'),
    args,
    env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1', SHELL: '/bin/bash', WAYLAND_DEBUG: 'client'}
  });
  try {
    await measure(app, profile.tempHome);
  } finally {
    await app.close();
  }
} finally {
  await profile.cleanup();
}
