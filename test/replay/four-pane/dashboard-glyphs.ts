/** @file Pair transient dashboard glyph references with pixels from one capture. */
import type {Area, Surface} from './captures';
import {glyphMaskDice, type CapturedGlyphCell} from './glyph-mask';
import {readPngDimensions} from './raster-geometry';
import {renderExpectedGlyphCells, type GlyphReferenceResult} from './glyph-reference';
import {provisionalGlyphDiceThreshold, type SelectedGlyphProbe} from './selected-glyph';
type ProgressGlyph = Readonly<{column: number; glyph: string}>;
export type Banner = {
  area: Area;
  columns: number;
  rows: number;
  screenWidth: number;
  screenHeight: number;
  uid: string;
  generation: number;
  sliding: boolean;
  progressCells: readonly number[];
  progressGlyphs: readonly ProgressGlyph[];
};
export type CellRasterEvidence = {column: number; width: number; height: number; before: string; after: string};

/** Example: start this with captureAreas to sample the same slide. */
export async function referenceProgress(surface: Surface, banner: Banner, first: Buffer) {
  const size = readPngDimensions(first);
  if (!size || !banner.sliding) return [];
  const visibleColumns = banner.columns * (banner.area.width / banner.screenWidth);
  const candidates = banner.progressGlyphs.map((progress) => {
    const left = Math.floor((progress.column * size.width) / visibleColumns);
    const right = Math.floor(((progress.column + 1) * size.width) / visibleColumns);
    const probe: SelectedGlyphProbe = {
      pane: 3,
      workload: 'dashboard',
      uid: banner.uid,
      generation: banner.generation,
      marker: progress.glyph,
      row: 9,
      column: progress.column,
      columns: banner.columns,
      rows: banner.rows
    };
    return {
      probe,
      width: (right - left) * banner.columns,
      height: size.height * banner.rows,
      screenHeight: banner.screenHeight
    };
  });
  return surface.page.evaluate(renderExpectedGlyphCells, candidates);
}

/** Example: a changed cell with no corresponding glyph reference earns no match. */
export function matchingProgressGlyphs(
  references: readonly GlyphReferenceResult[],
  rasterEvidence: readonly CellRasterEvidence[]
) {
  return references.flatMap((reference) => {
    if (!reference.valid) return [];
    const expected = reference.cells.at(0);
    if (!expected) return [];
    const measured = rasterEvidence.find((cell) => cell.column === expected.column);
    if (!measured) return [];
    if (measured.width !== expected.width || measured.height !== expected.height) return [];
    const capture: CapturedGlyphCell = {...expected, actual: measured.after};
    const score = glyphMaskDice({cell: capture});
    return score !== null && score >= provisionalGlyphDiceThreshold ? [measured.column] : [];
  });
}
