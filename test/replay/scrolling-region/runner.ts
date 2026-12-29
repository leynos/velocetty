/**
 * @file Replay the region oracle through a real Electron PTY across selected renderers.
 * The CLI owns run-level reports. Checkpoint comparisons remain independent of evidence writes.
 */
import {guardHashes, scaledScreen, measureVisualRows, type VisualRows, inkRows} from './pixels';
import {compareCheckpoint, observedFrame, attributeDifferences} from './checkpoint';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import type {Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {installProbe, snapshot} from '../probe';
import {buildScrollingRegionTrace, geometry, stressChunks, stressCycles, traceDigest} from './oracle';
import type {TraceStep} from './oracle';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const steps = buildScrollingRegionTrace();

export class ReplayMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayMismatch';
  }
}

async function twoFrames(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
}

async function prepare(page: Page, home: string) {
  await waitForRendererReady(page, 45_000);
  await page.locator('.xterm').first().click();
  await page.keyboard.insertText(
    'stty -echo -opost; while true; do if test -f "$HOME/go"; then cat "$HOME/block"; rm "$HOME/go"; fi; sleep 0.02; done'
  );
  await page.keyboard.press('Enter');
  await writeFile(path.join(home, 'block'), 'REGION-PROBE');
  await writeFile(path.join(home, 'go'), '');
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, 'go')).exists()),
    10_000,
    'PTY handshake timed out'
  );
  await installProbe(page, geometry);
  // Software Xvfb can mount the terminal before its first text paint.
  await page.waitForTimeout(1500);
}

async function resetTerminal(page: Page) {
  await page.evaluate(({columns, rows}) => {
    const {term, writes, frames} = globalThis.__baudProbe;
    term.resize(columns, rows);
    if (term.cols !== columns || term.rows !== rows) throw new Error('Region probe requires a 12 by 8 grid');
    term.reset();
    writes.length = 0;
    frames.length = 0;
  }, geometry);
  await twoFrames(page);
}

async function deliver(page: Page, home: string, bytes: Uint8Array, expectedLength: number) {
  await writeFile(path.join(home, 'block'), bytes);
  await writeFile(path.join(home, 'go'), '');
  await waitForCondition(
    async () => !(await Bun.file(path.join(home, 'go')).exists()),
    10_000,
    'PTY acknowledgement missing'
  );
  await waitForCondition(
    () =>
      page.evaluate((length) => {
        const {writes} = globalThis.__baudProbe;
        return (
          writes.every((sample) => sample.lag >= 0) &&
          new TextEncoder().encode(writes.map((sample) => sample.data).join('')).length >= length
        );
      }, expectedLength),
    10_000,
    'Parser checkpoint timed out'
  );
}

async function rendererBackend(page: Page): Promise<'webgl' | 'canvas' | 'dom'> {
  if ((await liveContexts(page)) > 0) return 'webgl';
  return (await page.locator('.term_active .xterm-rows').count()) > 0 ? 'dom' : 'canvas';
}

async function captureScreen(page: Page) {
  const screen = page.locator('.term_active .xterm-screen').first();
  const box = await screen.boundingBox();
  if (!box) throw new Error('Terminal screen has no bounds');
  const scale = await page.evaluate(() => devicePixelRatio);
  return page.screenshot({clip: scaledScreen(box, scale), scale: 'device'});
}

async function pictureEvidence(page: Page, step: TraceStep, metrics?: VisualRows) {
  const png = await captureScreen(page);
  const pixels = await page.evaluate(async (encoded) => {
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (character) => character.codePointAt(0) ?? 0);
    const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/png'}));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot decode screenshot pixels');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const {data, width, height} = context.getImageData(0, 0, canvas.width, canvas.height);
    return {width, height, rgba: [...data]};
  }, png.toString('base64'));
  const measured = metrics ?? measureVisualRows(inkRows(pixels));
  const guards = guardHashes(pixels, step.expected.guardRows, measured);
  return {png, visual: {picture: sha256(png), guards, metrics: measured}};
}

type DeliveryOptions = Readonly<{page: Page; home: string; step: TraceStep; cycle: number; prior: Buffer}>;

async function deliverChunks({page, home, step, cycle, prior}: DeliveryOptions) {
  let delivered = prior;
  const chunks = cycle < 0 ? [step.bytes] : stressChunks(step.bytes, cycle);
  for (const chunk of chunks) {
    delivered = Buffer.concat([delivered, Buffer.from(chunk)]);
    await deliver(page, home, chunk, delivered.length);
  }
  return delivered;
}

type CheckpointOptions = Readonly<{
  page: Page;
  step: TraceStep;
  delivered: Buffer;
  capturePictures: boolean;
  visualMetrics?: VisualRows;
  guardBaseline: Record<number, string>;
}>;

async function captureCheckpoint(options: CheckpointOptions) {
  const {page, step, delivered, capturePictures, visualMetrics, guardBaseline} = options;
  await twoFrames(page);
  const state = await snapshot(page);
  const observedBytes = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  const actual = observedFrame(state);
  const image = capturePictures ? await pictureEvidence(page, step, visualMetrics) : null;
  const visual = image?.visual ?? null;
  const differences = compareCheckpoint({
    step,
    actual,
    columns: state.columns,
    rows: state.rows,
    observedBytes,
    delivered,
    guards: visual?.guards,
    guardBaseline
  });
  differences.push(...attributeDifferences(state, step.expected));
  return {
    checkpoint: {
      id: step.id,
      expected: step.expected,
      actual,
      geometry: [state.columns, state.rows],
      firstCells: state.lines.slice(state.scrollback, state.scrollback + geometry.rows).map((line) => line.cells[0]),
      delivered: sha256(delivered),
      visual,
      differences
    },
    png: image?.png ?? (differences.length > 0 ? await captureScreen(page) : undefined)
  };
}

async function writeEvidenceOrThrowMismatch(
  {checkpoint, png}: Awaited<ReturnType<typeof captureCheckpoint>>,
  evidenceDir: string
) {
  if (png) await writeFile(path.join(evidenceDir, `${checkpoint.id}.png`), png);
  if (checkpoint.differences.length === 0) return;
  await writeFile(path.join(evidenceDir, 'mismatch.json'), JSON.stringify(checkpoint, null, 2));
  throw new ReplayMismatch(`${checkpoint.id}: ${checkpoint.differences.join('; ')}`);
}

type ReplayOptions = Readonly<{page: Page; home: string; cycle: number; evidenceDir: string; capturePictures: boolean}>;

async function replay({page, home, cycle, evidenceDir, capturePictures}: ReplayOptions) {
  await resetTerminal(page);
  let delivered: Buffer = Buffer.alloc(0);
  let guardBaseline: Record<number, string> = {};
  let visualMetrics: VisualRows | undefined;
  const checkpoints = [];
  for (const step of steps) {
    delivered = await deliverChunks({page, home, step, cycle, prior: delivered});
    const capture = await captureCheckpoint({
      page,
      step,
      delivered,
      capturePictures,
      visualMetrics,
      guardBaseline
    });
    await writeEvidenceOrThrowMismatch(capture, evidenceDir);
    const {checkpoint} = capture;
    const {visual} = checkpoint;
    if (visual) visualMetrics = visual.metrics;
    if (visual && step.baseline) guardBaseline = visual.guards;
    checkpoints.push(checkpoint);
  }
  return checkpoints;
}

async function dependencyVersion(buildRoot: string, packagePath: string) {
  const contents = await readFile(path.join(buildRoot, packagePath), 'utf8');
  // SAFETY: These paths name installed package manifests, each of which has a version string.
  const metadata = JSON.parse(contents) as {version: string};
  return metadata.version;
}

async function xtermVersionPath(buildRoot: string) {
  const versionPath = (await Bun.file(path.join(buildRoot, 'node_modules/@xterm/xterm/package.json')).exists())
    ? 'node_modules/@xterm/xterm/package.json'
    : 'node_modules/xterm/package.json';
  return versionPath;
}

type RegionRun = Readonly<{
  destination: string;
  buildRoot: string;
  requestedRenderer: 'webgl' | 'canvas' | 'dom';
  isStress: boolean;
  gpuFlags: readonly string[];
}>;

/** Example: the CLI passes a fresh evidence directory and a prebuilt, read-only application root. */
export async function runScrollingRegion({destination, buildRoot, requestedRenderer, isStress, gpuFlags}: RegionRun) {
  const profile = await createIsolatedE2EEnvironment();
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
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
          cursorBlink: false,
          webGLRenderer: requestedRenderer === 'webgl',
          webGLRendererMaxContexts: 1
        },
        plugins: [],
        localPlugins: []
      })
    });
    app = await _electron.launch({
      executablePath: path.join(buildRoot, 'node_modules/electron/dist/electron'),
      cwd: buildRoot,
      args: [
        '--no-sandbox',
        '--force-device-scale-factor=1',
        ...gpuFlags,
        path.join(buildRoot, 'dist/app/e2e-entry.mjs')
      ],
      env: {...profile.env, LANG: 'C.UTF-8', RUN_E2E: '1'}
    });
    const page = await app.firstWindow();
    await prepare(page, profile.tempHome);
    const backend = await rendererBackend(page);
    if (backend !== requestedRenderer) throw new Error(`Requested ${requestedRenderer}, actual backend ${backend}`);
    const cycles = isStress ? stressCycles : 1;
    const samples = [];
    for (let cycle = 0; cycle < cycles; cycle++) {
      const evidenceDir = path.join(destination, isStress ? `cycle-${String(cycle).padStart(2, '0')}` : 'short');
      await mkdir(evidenceDir, {recursive: true});
      samples.push(
        await replay({
          page,
          home: profile.tempHome,
          cycle: isStress ? cycle : -1,
          evidenceDir,
          capturePictures: !isStress
        })
      );
    }
    const versionPath = await xtermVersionPath(buildRoot);
    return {
      status: 'pass',
      buildRoot,
      requestedRenderer,
      backend,
      xterm: await dependencyVersion(buildRoot, versionPath),
      electron: await dependencyVersion(buildRoot, 'node_modules/electron/package.json'),
      trace: {sha256: traceDigest(steps), checkpoints: steps.map((step) => step.id), cycles},
      samples
    };
  } finally {
    await app?.close();
    await profile.cleanup();
  }
}
