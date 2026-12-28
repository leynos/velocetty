/** @file Confirm the dashboard status animation in both terminal state and captured raster. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {Page} from 'playwright';
import {captureAreas, type Surface, type Area} from './captures';
import {cropDashboardBanner} from './geometry';
import {hasMaterialRasterChange} from './presented';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
import type {InstrumentHandle} from './telemetry';
import type {PaneRegistration} from './observe';
type Banner = {area: Area; columns: number; screenWidth: number; sliding: boolean; progressCells: readonly number[]};
export type InteractionClock = Readonly<{now: () => number; sleep: (milliseconds: number) => Promise<void>}>;

async function banner(instrument: InstrumentHandle, pane: PaneRegistration): Promise<Banner> {
  const registeredPane = instrument.panes.find(({index}) => index === pane.index);
  if (!registeredPane) throw new Error(`Missing registered pane ${pane.index}`);
  const screen = await registeredPane.host.locator('.xterm-screen').boundingBox();
  if (!screen) throw new Error('No dashboard screen');
  const {rows, columns, progressCells} = await registeredPane.host.evaluate((host) => {
    const {term} = globalThis.fourPaneMount(host);
    const buffer = term.buffer.active;
    // Each of the three keys starts a 300 ms slide on row 9 in the pinned registry.
    const line = buffer.getLine(buffer.viewportY + 9);
    if (!line) throw new Error('Missing dashboard line');
    const text = line.translateToString();
    const progressCells = Array.from(text.matchAll(/[▉▊▋▌▍▎▏]/gu), (match) => match.index).filter(
      (column) => column + 1 <= term.cols * 0.8
    );
    return {rows: term.rows, columns: term.cols, progressCells};
  });
  const crop = cropDashboardBanner(screen, rows, columns, progressCells);
  return {
    area: crop.area,
    columns,
    screenWidth: screen.width,
    sliding: crop.progressCells.length > 0,
    progressCells: crop.progressCells
  };
}

const hash = (png: Buffer) => createHash('sha256').update(png).digest('hex');

type CellRasterEvidence = {column: number; before: string; after: string};

async function captureProgressCells(surface: Surface, beforePng: Buffer, afterPng: Buffer, after: Banner) {
  return surface.app.evaluate(
    ({nativeImage}, images) => {
      const before = nativeImage.createFromBuffer(Buffer.from(images.before, 'base64'));
      const after = nativeImage.createFromBuffer(Buffer.from(images.after, 'base64'));
      const beforeSize = before.getSize();
      const afterSize = after.getSize();
      if (beforeSize.width !== afterSize.width || beforeSize.height !== afterSize.height) return [];
      const visibleColumns = images.columns * (images.areaWidth / images.screenWidth);
      return images.progressCells.flatMap((column) => {
        if (column < 0 || column + 1 > visibleColumns) return [];
        const xStart = Math.floor((column * beforeSize.width) / visibleColumns);
        const xEnd = Math.floor(((column + 1) * beforeSize.width) / visibleColumns);
        const rectangle = {x: xStart, y: 0, width: xEnd - xStart, height: beforeSize.height};
        return [
          {
            column,
            before: before.crop(rectangle).toBitmap().toString('base64'),
            after: after.crop(rectangle).toBitmap().toString('base64')
          }
        ];
      });
    },
    {
      before: beforePng.toString('base64'),
      after: afterPng.toString('base64'),
      areaWidth: after.area.width,
      columns: after.columns,
      progressCells: after.progressCells,
      screenWidth: after.screenWidth
    }
  );
}

/** Return cells where the independent capture contains a material per-pixel change. */
export function rasterChangedCells(evidence: readonly CellRasterEvidence[]) {
  return evidence.flatMap(({column, before, after}) => (hasMaterialRasterChange(before, after) ? [column] : []));
}

/** Example: only changed raster cells at all expected progress glyphs confirm a visible slide. */
export function observedChange(before: Banner, after: Banner, changedCells: readonly number[]) {
  const stable = isDeepStrictEqual(before.area, after.area);
  const stableGrid = before.columns === after.columns && before.screenWidth === after.screenWidth;
  return (
    stable &&
    stableGrid &&
    !before.sliding &&
    after.sliding &&
    after.progressCells.length > 0 &&
    after.progressCells.every((column) => changedCells.includes(column))
  );
}

type Observation = {elapsed: number; observed: boolean};

/** Example: a partially painted first frame cannot supply cells to a later capture. */
export async function waitForSlide<T extends Observation>(capture: () => Promise<T>, pause: () => Promise<void>) {
  const attempts: Observation[] = [];
  for (;;) {
    const frame = await capture();
    const {elapsed, observed} = frame;
    attempts.push({elapsed, observed});
    if (observed || elapsed >= 900) return {frame, attempts};
    await pause();
  }
}

async function captureSlide({
  surface,
  instrument,
  dashboard,
  before,
  first,
  begin,
  clock
}: Readonly<{
  surface: Surface;
  instrument: InstrumentHandle;
  dashboard: PaneRegistration;
  before: Banner;
  first: Buffer;
  begin: number;
  clock: InteractionClock;
}>) {
  const after = await banner(instrument, dashboard);
  const [last] = await captureAreas(surface, [after.area]);
  const elapsed = clock.now() - begin;
  const rasterEvidence = await captureProgressCells(surface, first, last, after);
  const visibleChangedCells = rasterChangedCells(rasterEvidence);
  const observed = elapsed <= 900 && observedChange(before, after, visibleChangedCells);
  return {after, last, elapsed, visibleChangedCells, observed};
}

async function pressDashboard(page: Page, dashboard: PaneRegistration, key: string, clock: InteractionClock) {
  const {host} = dashboard;
  const terminalInput = host.locator('.xterm-helper-textarea');
  await host.click();
  await waitForCondition(
    () => terminalInput.evaluate((node) => node === document.activeElement),
    5000,
    'Dashboard terminal input did not acquire focus'
  );
  const begin = clock.now();
  await page.keyboard.press(key);
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
  return {begin, input: clock.now() - begin};
}

async function persistInputEvidence(folder: string, step: number, before: Buffer, after: Buffer) {
  const prefix = path.join(folder, `input-${step}`);
  await Promise.all([writeFile(`${prefix}-before.png`, before), writeFile(`${prefix}-after.png`, after)]);
}

/** Example: step zero presses 1 and waits for the status banner to start sliding. */
export async function interact({
  surface,
  step,
  folder,
  instrument,
  clock
}: Readonly<{
  surface: Surface;
  step: number;
  folder: string;
  instrument: InstrumentHandle | undefined;
  clock: InteractionClock;
}>) {
  const {page} = surface;
  if (!instrument) throw new Error('Missing four-pane instrument handle');
  if (instrument.page !== page) throw new Error('Instrument handle belongs to a different page');
  const dashboard = instrument.panes.find(({index}) => index === 3);
  if (!dashboard) throw new Error('Missing dashboard pane handle');
  const key = String(1 + (step % 3));
  const before = await banner(instrument, dashboard);
  const [first] = await captureAreas(surface, [before.area]);
  const {begin, input} = await pressDashboard(page, dashboard, key, clock);
  const {frame, attempts} = await waitForSlide(
    () => captureSlide({surface, instrument, dashboard, before, first, begin, clock}),
    () => clock.sleep(15)
  );
  const {after, last, elapsed, visibleChangedCells, observed} = frame;
  await persistInputEvidence(folder, step, first, last);
  return {
    step,
    input,
    key,
    before: {...before, hash: hash(first)},
    after: {...after, hash: hash(last)},
    attempts,
    progressEvidence: {expectedCells: after.progressCells, visibleChangedCells},
    presentationMs: observed ? elapsed : null
  };
}
