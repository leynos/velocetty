/** @file Crop one Electron content frame in its own coordinate space, including after browser zoom. */
import type {ElectronApplication, Page} from 'playwright';
import type {RasterCellPixels, RasterCellPosition} from './presented';
import {rasterCellAreaFor, readPngDimensions, type RasterDimensions, type RasterGrid} from './raster-geometry';
export {captureGlyphPixels, type GlyphPixelCapture} from './glyph-capture';
export type Area = {x: number; y: number; width: number; height: number};
export type Surface = {app: ElectronApplication; page: Page};
export type PaneFrame = Readonly<{png: Buffer; screen: Area}>;

export type RasterCellRequest = Readonly<{
  pane: number;
  before: Buffer;
  after: Buffer;
  columns: number;
  rows: number;
  cells: readonly RasterCellPosition[];
}>;

export type RasterCellCapture = Readonly<{
  pane: number;
  valid: boolean;
  cells: readonly RasterCellPixels[];
  reason: string | null;
}>;

type PreparedCell = Readonly<{cell: RasterCellPosition; area: Area}>;
type PreparedPane =
  | Readonly<{pane: number; valid: false; reason: string}>
  | Readonly<{
      pane: number;
      valid: true;
      before: string;
      after: string;
      cells: readonly PreparedCell[];
    }>;

const invalidRasterReason = 'Captured screen dimensions differ';
type RasterCellAreaArguments = readonly [
  cell: RasterCellPosition,
  columns: number,
  rows: number,
  width: number,
  height: number
];

/** Example: rasterCellArea({row:1,column:2},4,2,40,20) crops one 10px cell. */
export function rasterCellArea(
  cell: RasterCellPosition,
  columns: number,
  rows: number,
  width: number,
  height: number
): Area;
export function rasterCellArea(...args: RasterCellAreaArguments): Area {
  const [cell, columns, rows, width, height] = args;
  const grid: RasterGrid = {columns, rows};
  const dimensions: RasterDimensions = {width, height};
  return rasterCellAreaFor({cell, grid, dimensions});
}

function sameRasterDimensions(before: RasterDimensions, after: RasterDimensions) {
  if (before.width !== after.width) return false;
  if (before.height !== after.height) return false;
  return true;
}

function prepareRasterPane(request: RasterCellRequest): PreparedPane {
  const beforeSize = readPngDimensions(request.before);
  if (beforeSize === null) return {pane: request.pane, valid: false, reason: invalidRasterReason};
  const afterSize = readPngDimensions(request.after);
  if (afterSize === null) return {pane: request.pane, valid: false, reason: invalidRasterReason};
  if (!sameRasterDimensions(beforeSize, afterSize)) {
    return {pane: request.pane, valid: false, reason: invalidRasterReason};
  }

  const cells = request.cells.map((cell) => ({
    cell,
    area: rasterCellArea(cell, request.columns, request.rows, beforeSize.width, beforeSize.height)
  }));
  return {
    pane: request.pane,
    valid: true,
    before: request.before.toString('base64'),
    after: request.after.toString('base64'),
    cells
  };
}

/** Example: nativeArea({x:20,y:10,width:30,height:10},1.2) starts at (24,12). */
export function nativeArea(area: Area, zoom: number) {
  const x = Math.round(area.x * zoom);
  const y = Math.round(area.y * zoom);
  if (x < 0 || y < 0) throw new Error('Negative capture position');
  return {
    x,
    y,
    width: Math.round((area.x + area.width) * zoom) - x,
    height: Math.round((area.y + area.height) * zoom) - y
  };
}

/** Example: captureAreas(run, panes) crops four independent terminals from one application frame. */
export async function captureAreas({app}: Surface, areas: Area[]) {
  const zoom = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  const native = areas.map((area) => nativeArea(area, zoom));
  return captureNativeAreas(app, native);
}

/** Example: use the same native rectangles for a frame and its independent glyph references. */
export async function captureNativeAreas(app: Surface['app'], native: Area[]) {
  const images = await app.evaluate(async ({BrowserWindow}, regions) => {
    const frame = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
    const size = frame.getSize();
    return regions.map((rect) => {
      if (rect.x + rect.width > size.width || rect.y + rect.height > size.height)
        throw new Error(`Crop outside application frame: ${JSON.stringify({rect, size})}`);
      const crop = frame.crop(rect);
      if (crop.isEmpty()) throw new Error('Empty terminal capture');
      return crop.toPNG().toString('base64');
    });
  }, native);
  return images.map((image) => Buffer.from(image, 'base64'));
}

/** Measure each requested terminal cell in matching before and after screen captures. */
export async function captureRasterCellPairs({app}: Surface, requests: readonly RasterCellRequest[]) {
  const input = requests.map((request) => prepareRasterPane(request));
  return app.evaluate(({nativeImage}, panes): RasterCellCapture[] => {
    const invalidCaptureReason = 'Captured screen dimensions differ';
    return panes.map((pane) => {
      if (!pane.valid) return {pane: pane.pane, valid: false, cells: [], reason: pane.reason};
      const before = nativeImage.createFromBuffer(Buffer.from(pane.before, 'base64'));
      const after = nativeImage.createFromBuffer(Buffer.from(pane.after, 'base64'));
      if (before.isEmpty()) return {pane: pane.pane, valid: false, cells: [], reason: invalidCaptureReason};
      if (after.isEmpty()) return {pane: pane.pane, valid: false, cells: [], reason: invalidCaptureReason};
      const beforeSize = before.getSize();
      const afterSize = after.getSize();
      if (beforeSize.width !== afterSize.width) {
        return {pane: pane.pane, valid: false, cells: [], reason: invalidCaptureReason};
      }
      if (beforeSize.height !== afterSize.height) {
        return {pane: pane.pane, valid: false, cells: [], reason: invalidCaptureReason};
      }
      const cells = pane.cells.map(({cell, area}) => ({
        pane: pane.pane,
        ...cell,
        before: before.crop(area).toBitmap().toString('base64'),
        after: after.crop(area).toBitmap().toString('base64')
      }));
      return {pane: pane.pane, valid: true, cells, reason: null};
    });
  }, input);
}
