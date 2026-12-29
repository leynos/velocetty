/** @file Guard glyph capture against Playwright's serialized evaluation boundary. */
import {runInNewContext} from 'node:vm';
import {expect, test} from 'bun:test';
import type {PaneFrame} from '../replay/four-pane/captures';
import {captureGlyphPixels} from '../replay/four-pane/glyph-capture';
import {rasterCellAreaFor, type RasterRectangle} from '../replay/four-pane/raster-geometry';
import type {SelectedGlyphProbe} from '../replay/four-pane/selected-glyph';

type GlyphActualRequest = Readonly<{
  probe: SelectedGlyphProbe;
  png: string;
  width: number;
  height: number;
  cells: readonly Readonly<{row: number; column: number; glyph: string; area: RasterRectangle}>[];
}>;

type FakeImage = Readonly<{
  isEmpty(): boolean;
  getSize(): Readonly<{width: number; height: number}>;
  crop(area: RasterRectangle): Readonly<{toBitmap(): Buffer}>;
}>;

type SerializedCapture = (
  electron: Readonly<{nativeImage: Readonly<{createFromBuffer(png: Buffer): FakeImage}>}>,
  requests: readonly GlyphActualRequest[]
) => Awaited<ReturnType<Parameters<typeof captureGlyphPixels>[0]>>;

function pngWithDimensions(width: number, height: number) {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

const probe: SelectedGlyphProbe = {
  pane: 0,
  workload: 'recap',
  uid: 'pane-0',
  generation: 1,
  marker: 'AB',
  row: 1,
  column: 1,
  columns: 4,
  rows: 2
};

test('serialized glyph capture crops canonical selected-cell areas without module closures', async () => {
  const dimensions = {width: 7, height: 3};
  const expectedPixels = Buffer.alloc(16, 255).toString('base64');
  const frame: PaneFrame = {
    png: pngWithDimensions(dimensions.width, dimensions.height),
    screen: {x: 0, y: 0, width: dimensions.width, height: dimensions.height}
  };
  const reference = {
    pane: probe.pane,
    valid: true as const,
    cells: [...probe.marker].map((glyph, offset) => ({
      pane: probe.pane,
      row: probe.row,
      column: probe.column + offset,
      glyph,
      width: 2,
      height: 2,
      alternatives: [],
      expected: expectedPixels
    }))
  };
  const cropped: RasterRectangle[] = [];
  const nativeImage = {
    createFromBuffer: (_png: Buffer): FakeImage => ({
      isEmpty: () => false,
      getSize: () => dimensions,
      crop: (area) => {
        cropped.push(area);
        return {toBitmap: () => Buffer.alloc(area.width * area.height * 4)};
      }
    })
  };
  const evaluate: Parameters<typeof captureGlyphPixels>[0] = async (callback, requests) => {
    // SAFETY: The VM runs only the typed crop callback, against the subset of nativeImage it uses.
    const serialized = runInNewContext(`(${callback.toString()})`, {Buffer}) as SerializedCapture;
    return serialized({nativeImage}, requests);
  };
  const captured = await captureGlyphPixels(evaluate, [frame], [probe], [reference]);
  const expectedAreas = [...probe.marker].map((_, offset) =>
    rasterCellAreaFor({
      cell: {row: probe.row, column: probe.column + offset},
      grid: {columns: probe.columns, rows: probe.rows},
      dimensions
    })
  );

  expect(cropped).toEqual(expectedAreas);
  expect(captured.results[0]).toMatchObject({valid: true, reason: null, cells: [{glyph: 'A'}, {glyph: 'B'}]});
});
