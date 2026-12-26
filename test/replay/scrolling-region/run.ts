/** @file Replay the independent region oracle through Electron, PTY and both renderers. */
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright';
import type {Page} from 'playwright';
import {createIsolatedE2EEnvironment, waitForRendererReady} from '../../e2e/electron-e2e-helpers';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import {liveContexts} from '../contexts';
import {installProbe, snapshot} from '../probe';
import {buildScrollingRegionTrace, compareFrame, geometry, stressChunks, stressCycles, traceDigest} from './oracle';
import type {ExpectedFrame, TraceStep} from './oracle';

const destination = process.argv[2];
if (!destination) throw new Error('Pass a scratch evidence directory');
let requestedRenderer: 'dom' | 'canvas' | 'webgl' = 'webgl';
if (process.argv.includes('--canvas')) requestedRenderer = 'canvas';
if (process.argv.includes('--dom')) requestedRenderer = 'dom';
const isStress = process.argv.includes('--stress');
const buildRoot = path.resolve(process.env.BAUD_APP_ROOT ?? process.cwd());
const gpuFlags =
  process.env.BAUD_DISABLE_GPU === '1' ? ['--disable-gpu', '--ozone-platform=x11'] : ['--use-angle=swiftshader'];
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const steps = buildScrollingRegionTrace();

class ReplayMismatch extends Error {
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
  await installProbe(page);
  // Software Xvfb can mount the terminal before its first text paint.
  await page.waitForTimeout(1500);
  await page.evaluate(({columns, rows}) => {
    const term = globalThis.__baudProbe.term;
    const resize = term.resize.bind(term);
    // A later FitAddon resize would change the meaning of the bottom margin.
    // This fixture pins geometry while still exercising the real PTY and parser.
    term.resize = (nextColumns, nextRows) => {
      if (nextColumns === columns && nextRows === rows) resize(nextColumns, nextRows);
    };
  }, geometry);
}

async function resetTerminal(page: Page) {
  await page.evaluate(({columns, rows}) => {
    const {term, writes, frames} = globalThis.__baudProbe;
    term.resize(columns, rows);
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

type TerminalSnapshot = Awaited<ReturnType<typeof snapshot>>;

function observedFrame(state: TerminalSnapshot): Pick<ExpectedFrame, 'rows' | 'cursor' | 'scrollback' | 'redBoldRow'> {
  const visible = state.lines.slice(state.scrollback, state.scrollback + geometry.rows);
  const [column, row] = state.cursor;
  const redBoldRow = visible.findIndex(
    (line) => line.text === '03' && line.cells[0]?.[2] === 1 && Boolean(line.cells[0]?.[4])
  );
  return {
    rows: visible.map((line) => line.text),
    cursor: [column, row],
    scrollback: state.scrollback,
    redBoldRow: redBoldRow === -1 ? null : redBoldRow
  };
}

async function rendererBackend(page: Page): Promise<'webgl' | 'canvas' | 'dom'> {
  if ((await liveContexts(page)) > 0) return 'webgl';
  return (await page.locator('.term_active .xterm-rows').count()) > 0 ? 'dom' : 'canvas';
}

type VisualRows = Readonly<{firstTextTop: number; stride: number; textHeight: number}>;

async function decodeInkRows(encoded: string): Promise<boolean[]> {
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
  const {data} = context.getImageData(0, 0, canvas.width, canvas.height);
  const background = [data[0], data[1], data[2]];
  return Array.from({length: canvas.height}, (_, y) => {
    for (let x = 0; x < canvas.width; x++) {
      const pixel = (y * canvas.width + x) * 4;
      if (background.some((value, channel) => Math.abs(data[pixel + channel] - value) > 30)) return true;
    }
    return false;
  });
}

function inkGroups(inkRows: readonly boolean[]) {
  const groups: {start: number; end: number}[] = [];
  for (let y = 0; y < inkRows.length; y++) {
    if (!inkRows[y]) continue;
    const last = groups.at(-1);
    if (last?.end === y - 1) last.end = y;
    else groups.push({start: y, end: y});
  }
  return groups;
}

async function measureVisualRows(page: Page, picture: Buffer): Promise<VisualRows> {
  const groups = inkGroups(await page.evaluate(decodeInkRows, picture.toString('base64')));
  if (groups.length < 4) throw new Error('Cannot measure four text rows in the setup picture');
  const gaps = groups
    .slice(1, 6)
    .map((group, index) => group.start - groups[index].start)
    .toSorted((a, b) => a - b);
  return {
    firstTextTop: groups[0].start,
    stride: gaps[Math.floor(gaps.length / 2)],
    textHeight: groups[0].end - groups[0].start + 1
  };
}

async function guardPictures(page: Page, rows: readonly number[], metrics: VisualRows) {
  const screen = page.locator('.term_active .xterm-screen').first();
  const box = await screen.boundingBox();
  if (!box) throw new Error('Terminal screen has no bounds');
  const pictures: Record<number, string> = {};
  for (const row of rows) {
    // A manually resized xterm can clip glyph rows at the screen edge. Cell
    // state checks every row; picture checks use fully visible cell interiors.
    const top = Math.round(box.y + metrics.firstTextTop + row * metrics.stride);
    const bottom = top + metrics.textHeight;
    if (bottom > box.y + box.height) continue;
    const picture = await page.screenshot({
      clip: {x: Math.round(box.x), y: top, width: Math.round(box.width), height: bottom - top}
    });
    pictures[row] = sha256(picture);
  }
  return pictures;
}

async function pictureEvidence(page: Page, step: TraceStep, evidenceDir: string, metrics?: VisualRows) {
  const picture = await page.locator('.term_active .xterm-screen').first().screenshot();
  await writeFile(path.join(evidenceDir, `${step.id}.png`), picture);
  const measured = metrics ?? (await measureVisualRows(page, picture));
  return {
    picture: sha256(picture),
    guards: await guardPictures(page, step.expected.guardRows, measured),
    metrics: measured
  };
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
  evidenceDir: string;
  delivered: Buffer;
  capturePictures: boolean;
  visualMetrics?: VisualRows;
  guardBaseline: Record<number, string>;
}>;

function changedGuards(guards: Record<number, string>, baseline: Record<number, string>): string[] {
  return Object.entries(guards)
    .filter(([row, hash]) => hash !== baseline[Number(row)])
    .map(([row]) => `guard row ${Number(row) + 1} changed in the picture`);
}

async function captureCheckpoint(options: CheckpointOptions) {
  const {page, step, evidenceDir, delivered, capturePictures, visualMetrics, guardBaseline} = options;
  await twoFrames(page);
  const state = await snapshot(page);
  const observedBytes = Buffer.from(state.writes.map((sample) => sample.data).join(''));
  const actual = observedFrame(state);
  const differences = compareFrame(step.expected, actual);
  if (state.columns !== geometry.columns || state.rows !== geometry.rows)
    differences.push(`terminal geometry changed to ${state.columns}x${state.rows}`);
  if (!observedBytes.equals(delivered)) differences.push('delivered bytes differ from the fixture prefix');
  const visual = capturePictures ? await pictureEvidence(page, step, evidenceDir, visualMetrics) : null;
  if (visual && !step.id.endsWith('setup')) differences.push(...changedGuards(visual.guards, guardBaseline));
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
    visual
  };
}

async function requireMatchingCheckpoint(
  checkpoint: Awaited<ReturnType<typeof captureCheckpoint>>['checkpoint'],
  evidenceDir: string
) {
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
    const {checkpoint, visual} = await captureCheckpoint({
      page,
      step,
      evidenceDir,
      delivered,
      capturePictures,
      visualMetrics,
      guardBaseline
    });
    if (visual) visualMetrics = visual.metrics;
    if (visual && step.id.endsWith('setup')) guardBaseline = visual.guards;
    checkpoints.push(checkpoint);
    await requireMatchingCheckpoint(checkpoint, evidenceDir);
  }
  return checkpoints;
}

async function dependencyVersion(packagePath: string) {
  const contents = await readFile(path.join(buildRoot, packagePath), 'utf8');
  // SAFETY: These paths name installed package manifests, each of which has a version string.
  const metadata = JSON.parse(contents) as {version: string};
  return metadata.version;
}

await mkdir(destination, {recursive: true});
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
  const versionPath = (await Bun.file(path.join(buildRoot, 'node_modules/@xterm/xterm/package.json')).exists())
    ? 'node_modules/@xterm/xterm/package.json'
    : 'node_modules/xterm/package.json';
  const report = {
    status: 'pass',
    buildRoot,
    requestedRenderer,
    backend,
    xterm: await dependencyVersion(versionPath),
    electron: await dependencyVersion('node_modules/electron/package.json'),
    trace: {sha256: traceDigest(steps), checkpoints: steps.map((step) => step.id), cycles},
    samples
  };
  await writeFile(path.join(destination, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`${report.xterm} ${backend}: ${cycles} cycles, ${steps.length} checkpoints each`);
} catch (error) {
  await writeFile(
    path.join(destination, 'failure.json'),
    JSON.stringify(
      {status: error instanceof ReplayMismatch ? 'regression' : 'infrastructure_failure', error: String(error)},
      null,
      2
    )
  );
  throw error;
} finally {
  await app?.close();
  await profile.cleanup();
}
