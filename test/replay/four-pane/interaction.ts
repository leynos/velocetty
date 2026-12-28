/** @file Confirm the dashboard status animation in both terminal state and captured raster. */
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {Page} from 'playwright';
import {captureAreas, type Surface, type Area} from './captures';
import {hasMaterialRasterChange} from './presented';
import {waitForCondition} from '../../e2e/terminal-restore-probe';
type Banner = {area: Area; columns: number; screenWidth: number; sliding: boolean; progressCells: number[]};

async function banner(page: Page): Promise<Banner> {
  const host = page.locator('.term_wrapper').nth(3);
  const screen = await host.locator('.xterm-screen').boundingBox();
  if (!screen) throw new Error('No dashboard screen');
  const {rows, columns, sliding, progressCells} = await host.evaluate((host) => {
    const term = globalThis.measuredPanes?.get(host);
    if (!term) throw new Error('Missing dashboard terminal');
    const buffer = term.buffer.active;
    // Each of the three keys starts a 300 ms slide on row 9 in the pinned registry.
    const line = buffer.getLine(buffer.viewportY + 9);
    if (!line) throw new Error('Missing dashboard line');
    const text = line.translateToString();
    const progressCells = Array.from(text.matchAll(/[▉▊▋▌▍▎▏]/gu), (match) => match.index).filter(
      (column) => column + 1 <= term.cols * 0.8
    );
    return {rows: term.rows, columns: term.cols, sliding: progressCells.length > 0, progressCells};
  });
  const height = screen.height / rows;
  // Exclude the right edge while the terminal is catching up with a splitter resize.
  return {
    area: {x: screen.x, y: screen.y + height * 9, width: screen.width * 0.8, height},
    columns,
    screenWidth: screen.width,
    sliding,
    progressCells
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

async function captureSlide(surface: Surface, before: Banner, first: Buffer, begin: number) {
  const after = await banner(surface.page);
  const [last] = await captureAreas(surface, [after.area]);
  const elapsed = performance.now() - begin;
  const rasterEvidence = await captureProgressCells(surface, first, last, after);
  const visibleChangedCells = rasterChangedCells(rasterEvidence);
  const observed = elapsed <= 900 && observedChange(before, after, visibleChangedCells);
  return {after, last, elapsed, visibleChangedCells, observed};
}

/** Example: step zero presses 1 and waits for the status banner to start sliding. */
export async function interact(surface: Surface, step: number, folder: string) {
  const {page} = surface;
  const key = String(1 + (step % 3));
  const dashboard = page.locator('.term_wrapper').nth(3);
  const terminalInput = dashboard.locator('.xterm-helper-textarea');
  await dashboard.click();
  await waitForCondition(
    () => terminalInput.evaluate((node) => node === document.activeElement),
    5000,
    'Dashboard terminal input did not acquire focus'
  );
  const before = await banner(page);
  const [first] = await captureAreas(surface, [before.area]);
  const begin = performance.now();
  await page.keyboard.press(key);
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  );
  const input = performance.now() - begin;
  const {frame, attempts} = await waitForSlide(
    () => captureSlide(surface, before, first, begin),
    () => Bun.sleep(15)
  );
  const {after, last, elapsed, visibleChangedCells, observed} = frame;
  const prefix = path.join(folder, `input-${step}`);
  await Promise.all([writeFile(`${prefix}-before.png`, first), writeFile(`${prefix}-after.png`, last)]);
  return {
    input,
    key,
    before: {...before, hash: hash(first)},
    after: {...after, hash: hash(last)},
    attempts,
    progressEvidence: {expectedCells: after.progressCells, visibleChangedCells},
    presentationMs: observed ? elapsed : null
  };
}
