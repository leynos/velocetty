/** @file Crop one Electron content frame in its own coordinate space, including after browser zoom. */
import type {ElectronApplication, Page} from 'playwright';
import type {RasterCellPosition} from './presented';
import {rasterCellAreaFor, type RasterDimensions, type RasterGrid} from './raster-geometry';
export {captureGlyphPixels, type GlyphPixelCapture} from './glyph-capture';
export type Area = {x: number; y: number; width: number; height: number};
export type Surface = {app: ElectronApplication; page: Page};
export type PaneFrame = Readonly<{png: Buffer; screen: Area}>;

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
