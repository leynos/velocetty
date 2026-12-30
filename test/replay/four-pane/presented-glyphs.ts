/** @file Match each changed buffer cell against an independent glyph reference. */
import {glyphMaskDice, type CapturedGlyphCell} from './glyph-mask';
import {provisionalGlyphDiceThreshold} from './selected-glyph';
import type {PaneCheckpoint, PanePresentationEvidence, RasterCellPosition} from './presented';

type PaneRasterResultInput = Readonly<{
  checkpoint: PaneCheckpoint;
  status: PanePresentationEvidence['status'];
  confirmedCells: readonly RasterCellPosition[];
  reason: string | null;
}>;

function result({checkpoint, status, confirmedCells, reason}: PaneRasterResultInput): PanePresentationEvidence {
  return {
    pane: checkpoint.pane,
    workload: checkpoint.workload,
    status,
    marker: checkpoint.marker,
    expectedCells: checkpoint.cells,
    confirmedCells,
    reason
  };
}

/** Require each changing buffer cell to depict its expected character in the captured raster. */
export function assessPaneRaster(checkpoint: PaneCheckpoint, evidence: readonly CapturedGlyphCell[]) {
  if (checkpoint.cells.length === 0) {
    return result({checkpoint, status: 'incomplete', confirmedCells: [], reason: 'No changed buffer cells to verify'});
  }
  const cells = new Map(evidence.map((cell) => [`${cell.row}:${cell.column}`, cell]));
  const confirmedCells: RasterCellPosition[] = [];
  for (const expected of checkpoint.cells) {
    const failure = capturedGlyphFailure(checkpoint, expected, cells);
    if (failure) return result({checkpoint, status: 'incomplete', confirmedCells, reason: failure});
    confirmedCells.push(expected);
  }
  return result({checkpoint, status: 'verified', confirmedCells, reason: null});
}

function capturedGlyphFailure(
  checkpoint: PaneCheckpoint,
  position: RasterCellPosition,
  cells: ReadonlyMap<string, CapturedGlyphCell>
): string | null {
  const glyph = [...checkpoint.witness][position.column - checkpoint.column];
  if (!glyph) return 'Changed buffer cell falls outside its selected content witness';
  const measured = cells.get(`${position.row}:${position.column}`);
  if (!measured || measured.glyph !== glyph) return 'Missing expected glyph measurement for a changed buffer cell';
  const score = glyphMaskDice({cell: measured});
  return score !== null && score >= provisionalGlyphDiceThreshold
    ? null
    : `Captured glyph at row ${position.row}, column ${position.column} does not match ${JSON.stringify(glyph)}`;
}
