/** @file Measure the disposable terminal through browser queries and injected evidence storage. */
import {terminalFont} from './decision';
import type {Configuration} from './launch';
import type {ElectronApplication, Page} from 'playwright';
import {mountMeasureAndRemoveFontSample} from '../browser-fonts';
import {verifyDelivery, buildReport} from './report';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {fingerprint} from '../compare';
import {snapshot} from '../probe';
import {replayPtyCommands} from '../pty-runtime';
import {waitForFit} from '../pty-fit';
import {defaultPtyTimeouts} from '../pty-options';
import {localPtyFiles} from '../pty-files';
import {electronWindowEvaluationPort} from './display-query';
import {exerciseScale} from './turnover';
import {inspectPane, inspectWindow, observeWayland} from './display';
import {assertGrid, geometry, grid} from './grid';
import {compareText} from './surface';
import {decodeInApp, negativeControl} from './codec';
import {changedPixels, digest, hasImageTile, type Pixels} from './raster';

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

async function frames(app: ElectronApplication, page: Page, pane: Awaited<ReturnType<typeof inspectPane>>) {
  // The SIXEL layer may reach the compositor after the text parser callback.
  await waitForCondition(
    async () => {
      const png = await captureFrame(app, page);
      return hasImageTile(await decodeInApp(app, png), pane);
    },
    10_000,
    'Missing presented SIXEL tile'
  );
  return sampleFrames(
    () => captureFrame(app, page),
    async (png) => {
      const frame = await decodeInApp(app, png);
      if (!hasImageTile(frame, pane)) throw new Error('SIXEL tile missing from captured frame');
      return frame;
    }
  );
}

/** For example, two altered pixels in the third capture contribute 2 to deviations[1]. */
export async function sampleFrames(capture: () => Promise<Buffer>, decode: (png: Buffer) => Promise<Pixels>) {
  const pictures = [];
  for (let index = 0; index < 3; index++) {
    const picture = await capture();
    pictures.push(picture);
  }
  const first = await decode(pictures[0]);
  const deviations = [];
  for (const picture of pictures.slice(1)) deviations.push(changedPixels(first, await decode(picture)));
  return {first, pictures, deviations, hashes: pictures.map((picture) => digest(picture))};
}

async function resizeViewport(app: ElectronApplication, page: Page, home: string) {
  await replayPtyCommands.prepare(page, home, null, localPtyFiles);
  // Wait for the debounced application fit after an actual viewport change.
  await app.evaluate(({BrowserWindow}) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(801, 400);
    win.setContentSize(800, 400);
  });
  await waitForCondition(() => page.evaluate(() => globalThis.__baudProbe.term.cols > 12), 10_000, 'Missing fit');
}

async function writeGrid(page: Page, home: string) {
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
  await replayPtyCommands.deliver(page, home, grid, {offset: grid.length, io: localPtyFiles});
}

type TrialSteps<T> = Readonly<{
  prepareViewport(): Promise<void>;
  waitForFit(): Promise<void>;
  prepareGrid(): Promise<void>;
  capture(): Promise<T>;
}>;

/** Example: an unfinished viewport fit must block both the grid write and the first screenshot. */
export async function captureFittedGrid<T>(steps: TrialSteps<T>) {
  await steps.prepareViewport();
  await steps.waitForFit();
  await steps.prepareGrid();
  return steps.capture();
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

async function readTrial(
  app: ElectronApplication,
  page: Page,
  protocol: ReturnType<typeof observeWayland>,
  lookup: Ports['lookup']
) {
  const pane = await inspectPane(page);
  const captures = await frames(app, page, pane);
  const gridState = await checkGrid(page);
  const window = await inspectWindow(electronWindowEvaluationPort(app), protocol, lookup);
  return {...captures, ...gridState, pane, window};
}

type PersistTrialInput = Readonly<{
  app: ElectronApplication;
  config: Configuration;
  ports: Ports;
  trial: Awaited<ReturnType<typeof readTrial>>;
  fonts: Awaited<ReturnType<typeof mountMeasureAndRemoveFontSample>>;
}>;

async function persistCapturedEvidence(
  save: Ports['save'],
  trial: PersistTrialInput['trial'],
  fonts: PersistTrialInput['fonts']
) {
  const {pictures, state} = trial;
  const saveJson = (name: string, data: unknown) => save(name, JSON.stringify(data, null, 2));
  await Promise.all(pictures.map((picture, index) => save(`app-${index}.png`, picture)));
  await saveJson('cells.json', state);
  await saveJson('fonts.json', fonts);
}

async function referenceControl(
  app: ElectronApplication,
  config: Configuration,
  ports: Ports,
  trial: PersistTrialInput['trial']
): Promise<Awaited<ReturnType<typeof negativeControl>> | null> {
  if (!config.reference) return null;
  const {cells, pane, window} = trial;
  if (window.scaleFactor !== 2) throw new Error('The enlargement control requires a 2× trial');
  const {info, bytes} = await ports.loadReference(config.reference);
  return negativeControl(app, info, bytes, {
    cells,
    font: terminalFont.parse(pane.font),
    renderer: pane.renderer,
    zoom: window.zoom
  });
}

async function persistReport(save: Ports['save'], report: ReturnType<typeof buildReport>) {
  await save('report.json', JSON.stringify(report, null, 2));
}

export async function persistTrial({app, config, ports, trial, fonts}: PersistTrialInput) {
  if (trial.pane.renderer !== config.renderer) {
    throw new Error(`Expected ${config.renderer}, observed ${trial.pane.renderer}`);
  }
  const {save, requestHostCapture, xtermVersion} = ports;
  await persistCapturedEvidence(save, trial, fonts);
  const control = await referenceControl(app, config, ports, trial);
  let textSurface = null;
  if (control) {
    await save('enlarged.png', control.png);
    textSurface = compareText(trial.first, control.image, trial.pane);
  }

  const host = await requestHostCapture(app);
  const report = buildReport({...trial, config, xtermVersion, textSurface, host});
  await persistReport(save, report);
  return report;
}

/** Example: measure(app, home, config, ports) returns only after the report is persisted. */
export async function measure(app: ElectronApplication, home: string, config: Configuration, ports: Ports) {
  const protocol = observeWayland(app.process().stderr);
  try {
    const page = await app.firstWindow();
    const trial = await captureFittedGrid({
      prepareViewport: () => resizeViewport(app, page, home),
      waitForFit: () => waitForFit(page, defaultPtyTimeouts.fitDebounceMs),
      prepareGrid: () => writeGrid(page, home),
      capture: () => readTrial(app, page, protocol, ports.lookup)
    });
    const fonts = await mountMeasureAndRemoveFontSample(page);
    const report = await persistTrial({app, config, ports, trial, fonts});
    if (process.env.HIDPI_SCALE_CYCLE === '1') {
      const cycle = await exerciseScale({
        app,
        page,
        renderer: config.renderer,
        save: ports.save,
        capture: () => captureFrame(app, page)
      });
      await ports.save('scale-cycle.json', JSON.stringify(cycle, null, 2));
      if (!cycle.selectionPreserved) throw new Error('The selected sentinel changed during the scale cycle');
    }
    return report;
  } finally {
    protocol.dispose();
  }
}
