/** @file Capture selected glyph cells and independent Canvas references. */
import {createHash} from 'node:crypto';
import type {PaneFrame} from './captures';
import type {SelectedGlyphProbe} from './selected-glyph';
import type {CapturedGlyphCell} from './glyph-mask';
import {readPngDimensions, rasterCellAreaFor, type RasterRectangle} from './raster-geometry';
import type {GlyphCaptureRequest, GlyphReferenceResult} from './glyph-reference';

export type GlyphPixelCapture = Readonly<{
  pane: number;
  valid: boolean;
  cells: readonly CapturedGlyphCell[];
  frameSha256: string | null;
  reason: string | null;
}>;

type GlyphActualCell = Readonly<{row: number; column: number; glyph: string; actual: string}>;
type GlyphActualCellRequest = Readonly<{
  row: number;
  column: number;
  glyph: string;
  area: RasterRectangle;
}>;
type GlyphActualRequest = Readonly<{
  probe: SelectedGlyphProbe;
  png: string;
  width: number;
  height: number;
  cells: readonly GlyphActualCellRequest[];
}>;
type GlyphActualResult =
  | Readonly<{pane: number; valid: true; cells: readonly GlyphActualCell[]}>
  | Readonly<{pane: number; valid: false; reason: string}>;

function prepareGlyphActualRequest(request: GlyphCaptureRequest & {png: string}): GlyphActualRequest {
  const {probe, png, width, height} = request;
  const cells = [...probe.marker].map((glyph, offset) => {
    const column = probe.column + offset;
    const area = rasterCellAreaFor({
      cell: {row: probe.row, column},
      grid: {columns: probe.columns, rows: probe.rows},
      dimensions: {width, height}
    });
    return {row: probe.row, column, glyph, area};
  });
  return {probe, png, width, height, cells};
}

type EvaluateCapture = (callback: typeof readCells, panes: GlyphActualRequest[]) => Promise<GlyphActualResult[]>;

function captureActualPixels(
  evaluate: EvaluateCapture,
  frames: readonly PaneFrame[],
  probes: readonly SelectedGlyphProbe[]
) {
  const requests = probes.flatMap((probe) => {
    const frame = frames.at(probe.pane);
    if (!frame) return [];
    const dimensions = readPngDimensions(frame.png);
    if (!dimensions) return [];
    return [
      {
        probe,
        png: frame.png.toString('base64'),
        screenHeight: frame.screen.height,
        width: dimensions.width,
        height: dimensions.height
      }
    ];
  });
  const actualRequests = requests.map((request) => prepareGlyphActualRequest(request));
  return evaluate(readCells, actualRequests);
}

// Serialized into Electron's main process. Keep the crop logic self-contained.
function readCells(
  {nativeImage}: Pick<typeof import('electron'), 'nativeImage'>,
  panes: readonly GlyphActualRequest[]
): GlyphActualResult[] {
  return panes.map(({probe, png, width, height, cells: requestedCells}) => {
    const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
    if (image.isEmpty()) return {pane: probe.pane, valid: false, reason: 'Captured pane image is empty'};
    const size = image.getSize();
    if (size.width !== width || size.height !== height) {
      return {pane: probe.pane, valid: false, reason: 'Captured pane dimensions changed'};
    }
    const cells = requestedCells.map(({row, column, glyph, area}) => {
      return {
        row,
        column,
        glyph,
        actual: image.crop(area).toBitmap().toString('base64')
      };
    });
    return {pane: probe.pane, valid: true, cells};
  });
}

function missingCaptureResult(
  probe: SelectedGlyphProbe,
  frameSha256: string | null,
  reason: string
): GlyphPixelCapture {
  return {pane: probe.pane, valid: false, cells: [], frameSha256, reason};
}

type ValidCapturePair = Readonly<{
  reference: Extract<GlyphReferenceResult, {valid: true}>;
  measured: Extract<GlyphActualResult, {valid: true}>;
}>;

function pairCells({reference, measured}: ValidCapturePair) {
  return reference.cells.flatMap((expected) => {
    const observed = measured.cells.find(({row, column}) => row === expected.row && column === expected.column);
    return observed
      ? [
          {
            row: expected.row,
            column: expected.column,
            glyph: expected.glyph,
            width: expected.width,
            height: expected.height,
            expected: expected.expected,
            alternatives: expected.alternatives,
            actual: observed.actual
          }
        ]
      : [];
  });
}

function resultForProbe(
  probe: SelectedGlyphProbe,
  frameSha256: string | null,
  reference: GlyphReferenceResult | undefined,
  measured: GlyphActualResult | undefined
): GlyphPixelCapture {
  if (!reference?.valid) {
    return {
      pane: probe.pane,
      valid: false,
      cells: [],
      frameSha256,
      reason: reference?.reason ?? 'Canvas reference missing'
    };
  }
  if (!measured?.valid) {
    return missingCaptureResult(probe, frameSha256, measured?.reason ?? 'Captured glyph pixels missing');
  }
  const cells = pairCells({reference, measured});
  const valid = cells.length === reference.cells.length;
  return {
    pane: probe.pane,
    valid,
    cells,
    frameSha256,
    reason: valid ? null : 'Captured glyph cell missing from the pane frame'
  };
}

/** Capture the selected marker cells and their independent Canvas references. */
export async function captureGlyphPixels(
  evaluate: EvaluateCapture,
  frames: readonly PaneFrame[],
  probes: readonly SelectedGlyphProbe[],
  references: readonly GlyphReferenceResult[]
): Promise<Readonly<{results: readonly GlyphPixelCapture[]; frameHashes: readonly (string | null)[]}>> {
  const frameHashes = frames.map(({png}) => createHash('sha256').update(png).digest('hex'));
  const available = probes.filter((probe) => {
    const frame = frames.at(probe.pane);
    return frame !== undefined && readPngDimensions(frame.png) !== null;
  });
  const actual = await captureActualPixels(evaluate, frames, available);
  const results = probes.map((probe) => {
    const frame = frames.at(probe.pane);
    const frameSha256 = frameHashes.at(probe.pane) ?? null;
    if (!frame || readPngDimensions(frame.png) === null) {
      return {
        pane: probe.pane,
        valid: false,
        cells: [],
        frameSha256,
        reason: 'Pane frame is missing or has invalid dimensions'
      };
    }
    return resultForProbe(
      probe,
      frameSha256,
      references.find((item) => item.pane === probe.pane),
      actual.find((item) => item.pane === probe.pane)
    );
  });
  return {results, frameHashes};
}
