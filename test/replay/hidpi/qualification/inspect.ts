/** @file Read the existing disposable HiDPI trials. All paths refer to a private evidence directory. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {auditEnlargement, auditZoom, withControlImages} from './control-audit';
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

const jsonObject = z.record(z.string(), z.unknown());
async function read(folder: string, name: string) {
  const text = await readFile(path.join(folder, name), 'utf8');
  return jsonObject.parse(JSON.parse(text));
}

type Capture = {file: string; expected: string};
// WSLg runs the Linux renderer, so it uses the same startup zoom default.
const linuxMatrixPlatforms = new Set<Trial['platform']>(['linux-wayland', 'linux-x11', 'wslg']);
async function verified(folder: string, {file, expected}: Capture) {
  const bytes = await readFile(path.join(folder, file));
  if (digest(bytes) !== expected) throw new Error('Capture digest mismatch');
  return bytes;
}

/** Example: inspectGrid(folder) also accepts a legacy Canvas capture as a separate baseline. */
export async function inspectGrid(folder: string) {
  const raw = await read(folder, 'report.json');
  const report = terminal.parse(raw);
  verifyCells(await read(folder, 'cells.json'), report.cells);
  const frames = await Promise.all(
    report.frames.map((hash, i) => verified(folder, {file: `app-${i}.png`, expected: hash}))
  );
  checkControl(report);
  if (report.control) await withControlImages(folder, (load) => auditEnlargement(load, report, raw.pane));
  return {report, app: {bytes: frames[0], ...report.physical}};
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
  await verified(folder, {file: 'title.png', expected: title.sha256});
  checkFixture(window.contentSize, [900, 600], percent);
  checkSize(window, title.physical, percent);
  if (title.blur.changed <= title.tolerance) throw new Error('Accepted blurred chrome');
  if (title.enlarged && title.enlarged.changed <= title.tolerance) throw new Error('Accepted enlarged chrome');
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

async function inspectStep(request: Trial, sample: ZoomStep, index: number) {
  const folder = request.terminal;
  const record = step.parse(await read(folder, `scale-${index}.json`));
  await verified(folder, {file: `scale-${index}.png`, expected: sample.hash});
  if (record.hash !== sample.hash || !isDeepStrictEqual(record.telemetry, sample.telemetry))
    throw new Error('Mixed zoom evidence');
  return record;
}

async function inspectCycle(request: Trial, report: Terminal) {
  const {steps, control} = cycle.parse(await read(request.terminal, 'scale-cycle.json'));
  const records = await Promise.all(steps.map((sample, index) => inspectStep(request, sample, index)));
  records.forEach((record, index) => checkZoom(steps[index], report, record.runtime.zoom));
  checkZoomSequence(
    request.platform,
    report.window.zoom,
    records.map((item) => item.runtime.zoom)
  );
  if (records.some((item) => item.state.cells !== records[0].state.cells)) throw new Error('Cells changed under zoom');
  if (control.stale <= records[2].tolerance || control.changed > records[2].tolerance)
    throw new Error('Invalid stale control');
  await withControlImages(request.terminal, (load) => auditZoom(load, control, records[2].tolerance));
  return {stale: control.stale, longestMs: Math.max(...records.map((item) => item.telemetry.longestFrameMs))};
}

/** Example: checkZoomSequence('windows', 1, [1, 1 / 1.2, 1, 1 / 1.2, 1]) accepts the Windows default cycle. */
export function checkZoomSequence(platform: Trial['platform'], initialZoom: number, observed: readonly number[]) {
  const defaultZoom = linuxMatrixPlatforms.has(platform) ? 1.2 : 1;
  if (Math.abs(initialZoom - defaultZoom) > 0.001) throw new Error('Unexpected platform default zoom');
  if (observed.length !== 5) throw new Error('Missing zoom transition');
  if (Math.abs(observed[0] - initialZoom) > 0.001) throw new Error('Initial zoom mismatch');
  for (const [index, zoom] of observed.entries()) {
    const expected = index % 2 === 0 ? initialZoom : initialZoom / 1.2;
    if (Math.abs(zoom - expected) > 0.001) throw new Error('Missing zoom transition');
  }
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
  const zoom = await inspectCycle(request, report);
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
