/** @file Map terminal cells to measured pane-raster rectangles. */
import type {RasterCellPosition} from './presented';

const outsideGrid = 'Raster cell is outside the terminal grid';
const emptyRectangle = 'Raster cell has no captured pixels';
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export type RasterDimensions = Readonly<{width: number; height: number}>;
export type RasterGrid = Readonly<{columns: number; rows: number}>;
export type RasterRectangle = {x: number; y: number; width: number; height: number};
type CellRasterGeometry = Readonly<{
  cell: RasterCellPosition;
  grid: RasterGrid;
  dimensions: RasterDimensions;
}>;
type CellAxis = Readonly<{coordinate: number; extent: number}>;
type RasterEdge = Readonly<{index: number; pixelExtent: number; cellCount: number}>;
type RectangleEdges = Readonly<{x: number; y: number; right: number; bottom: number}>;
type GridExtent = Readonly<{extent: number}>;

function requirePositiveExtent({extent}: GridExtent) {
  if (!Number.isInteger(extent)) throw new Error(outsideGrid);
  if (extent < 1) throw new Error(outsideGrid);
}

function requirePositiveGrid(grid: RasterGrid) {
  requirePositiveExtent({extent: grid.columns});
  requirePositiveExtent({extent: grid.rows});
}

function requireCoordinateInRange(axis: CellAxis) {
  if (axis.coordinate < 0) throw new Error(outsideGrid);
  if (axis.coordinate >= axis.extent) throw new Error(outsideGrid);
}

function requireCellInsideGrid(cell: RasterCellPosition, grid: RasterGrid) {
  requireCoordinateInRange({coordinate: cell.column, extent: grid.columns});
  requireCoordinateInRange({coordinate: cell.row, extent: grid.rows});
}

function edge({index, pixelExtent, cellCount}: RasterEdge) {
  return Math.floor((index * pixelExtent) / cellCount);
}

/** Example: a captured PNG reports its encoded raster width and height. */
export function readPngDimensions(png: Buffer): RasterDimensions | null {
  if (png.length < 24) return null;
  if (!png.subarray(0, pngSignature.length).equals(pngSignature)) return null;
  if (png.toString('ascii', 12, 16) !== 'IHDR') return null;
  return {width: png.readUInt32BE(16), height: png.readUInt32BE(20)};
}

function requireNonEmptyRectangle(edges: RectangleEdges) {
  if (edges.right <= edges.x) throw new Error(emptyRectangle);
  if (edges.bottom <= edges.y) throw new Error(emptyRectangle);
}

/** Example: grid cell (2,1) in a 4×2 grid over 40×20px starts at (20,10). */
export function rasterCellAreaFor({cell, grid, dimensions}: CellRasterGeometry): RasterRectangle {
  requirePositiveGrid(grid);
  requireCellInsideGrid(cell, grid);
  const edges = {
    x: edge({index: cell.column, pixelExtent: dimensions.width, cellCount: grid.columns}),
    y: edge({index: cell.row, pixelExtent: dimensions.height, cellCount: grid.rows}),
    right: edge({index: cell.column + 1, pixelExtent: dimensions.width, cellCount: grid.columns}),
    bottom: edge({index: cell.row + 1, pixelExtent: dimensions.height, cellCount: grid.rows})
  };
  requireNonEmptyRectangle(edges);
  return {x: edges.x, y: edges.y, width: edges.right - edges.x, height: edges.bottom - edges.y};
}
