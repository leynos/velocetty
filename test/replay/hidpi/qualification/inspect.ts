/** @file Read the existing disposable HiDPI trials. All paths refer to a private evidence directory. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {auditEnlargement, auditZoom, withControlImages} from './control-audit';
import {auditTitle} from './title-audit';
import {loadTitleReference} from '../chrome-reference';
import {digest} from '../raster';
import {checkFixture, checkBackend, checkBacking, checkZoom, type ZoomStep} from './geometry';
import type {Trial} from './matrix';
import {
  checkSize,
  checkControl,
  chromeGaps,
  chrome,
  cycle,
  limitations,
  step,
  terminal,
  verifyCells,
  type Terminal
} from './observation';
import {measureCrop} from './presentation';
import {checkZoomCells, checkZoomSequence} from './zoom-sequence';

const jsonObject = z.record(z.string(), z.unknown());
async function read(folder: string, name: string) {
  const text = await readFile(path.join(folder, name), 'utf8');
  return jsonObject.parse(JSON.parse(text));
}

type Capture = {file: string; expected: string};
async function verified(folder: string, {file, expected}: Capture) {
  const bytes = await readFile(path.join(folder, file));
  if (digest(bytes) !== expected) throw new Error('Capture digest mismatch');
  return bytes;
}

/** Example: inspectGrid(folder) also accepts a legacy Canvas capture as a separate baseline. */
export async function inspectGrid(folder: string) {
  const raw = await read(folder, 'report.json');
  const report = terminal.parse(raw);
  const baselineCells = verifyCells(await read(folder, 'cells.json'), report.cells);
  const frames = await Promise.all(
    report.frames.map((hash, i) => verified(folder, {file: `app-${i}.png`, expected: hash}))
  );
  checkControl(report);
  const verifiedFrames = new Map(frames.map((bytes, index) => [`app-${index}.png`, bytes]));
  await withControlImages(folder, (load) => auditEnlargement(load, report, raw.pane), verifiedFrames);
  return {report, baselineCells, app: {bytes: frames[0], ...report.physical}};
}

/** Example: compareHost(folder, crop) measures an approved synthetic window, never the desktop. */
export async function compareHost(folder: string, area: NonNullable<Trial['hostCrop']>) {
  return checkHost(folder, area, await inspectGrid(folder));
}

async function checkHost(
  folder: string,
  area: NonNullable<Trial['hostCrop']>,
  {report, app}: Awaited<ReturnType<typeof inspectGrid>>
) {
  if (!report.host) throw new Error('No host capture');
  const bytes = await verified(folder, {file: 'host.png', expected: report.host.sha256});
  return measureCrop({app, host: {bytes, ...report.host}}, area);
}

/** Example: inspectChrome(folder, 175) checks the raster and its deliberate blur. */
export async function inspectChrome(folder: string, percent: number) {
  const {title, window, setup, scale} = chrome.parse(await read(folder, 'report.json'));
  const bytes = await verified(folder, {file: 'title.png', expected: title.sha256});
  checkFixture(window.contentSize, [900, 600], percent);
  checkSize(window, title.physical, percent);
  const pinned = await loadTitleReference(window.scaleFactor, {
    electron: window.versions.electron,
    zoom: window.zoom,
    fixtureId: title.fixture
  });
  await withControlImages(
    folder,
    async (load, decode) => auditTitle(load, title, await decode(pinned)),
    new Map([['title.png', bytes]])
  );
  return {
    setup,
    forced: scale !== undefined,
    backend: window.backend,
    electron: window.versions.electron,
    edges: title.edges,
    blur: title.blur.changed,
    enlarged: title.enlarged?.changed,
    scale: window.scaleFactor
  };
}

type CycleRequest = Pick<Trial, 'terminal' | 'platform'>;

async function inspectStep(request: CycleRequest, sample: ZoomStep, index: number) {
  const folder = request.terminal;
  const record = step.parse(await read(folder, `scale-${index}.json`));
  await verified(folder, {file: `scale-${index}.png`, expected: sample.hash});
  if (record.hash !== sample.hash || !isDeepStrictEqual(record.telemetry, sample.telemetry))
    throw new Error('Mixed zoom evidence');
  return record;
}

/** A zoom sample can tighten the verified static budget, never widen it.
 * Example: zoomTolerance({tolerance: 1}, {tolerance: 100}) returns 1.
 */
export const zoomTolerance = (baseline: Pick<Terminal, 'tolerance'>, sample: Pick<z.infer<typeof step>, 'tolerance'>) =>
  Math.min(baseline.tolerance, sample.tolerance);

/** Example: inspectCycle(trial, await inspectGrid(trial.terminal)) verifies a complete zoom cycle. */
export async function inspectCycle(
  request: CycleRequest,
  {report, baselineCells}: Awaited<ReturnType<typeof inspectGrid>>
) {
  const {steps, control} = cycle.parse(await read(request.terminal, 'scale-cycle.json'));
  const records = await Promise.all(steps.map((sample, index) => inspectStep(request, sample, index)));
  records.forEach((record, index) => checkZoom(steps[index], report, record.runtime.zoom));
  checkZoomSequence(
    request.platform,
    report.window.zoom,
    records.map((item) => item.runtime.zoom)
  );
  checkZoomCells(
    baselineCells,
    records.map((item) => item.state.cells)
  );
  const tolerance = zoomTolerance(report, records[2]);
  if (control.stale <= tolerance || control.changed > tolerance) throw new Error('Invalid stale control');
  await withControlImages(request.terminal, (load) => auditZoom(load, control, tolerance));
  return {stale: control.stale, longestMs: Math.max(...records.map((item) => item.telemetry.longestFrameMs))};
}

/** Example: inspect(trial) preserves software and unavailable evidence as incomplete. */
export async function inspect(request: Trial) {
  const grid = await inspectGrid(request.terminal);
  const {report} = grid;
  checkFixture(report.window.contentSize, [800, 400], request.percent);
  checkBackend(request, report);
  checkBacking(report);
  checkSize(report.window, report.physical, request.percent);
  const gaps = limitations(request, report);
  const zoom = await inspectCycle(request, grid);
  const host = request.hostCrop ? await checkHost(request.terminal, request.hostCrop, grid) : null;
  const controls = request.chrome ? await inspectChrome(request.chrome, request.percent) : null;
  gaps.push(...chromeGaps(controls, report.window, request.percent));
  return {
    actual: report.window.scaleFactor,
    versions: report.window.versions,
    cells: report.cells,
    zoom,
    enlarged: report.control?.changed,
    host,
    controls,
    gaps
  };
}
