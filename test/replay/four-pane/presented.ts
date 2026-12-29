/** @file Match changing pane content with independent captured raster cells. */
import {workloadMarkers, workloadNames} from './qualification';

export type PaneCheckpointState = {
  uid: string;
  generation: number;
  lines: (string | undefined)[];
  cols: number;
  rows: number;
  webgl: boolean;
  dom: boolean;
  canvas: boolean;
};

export type RasterCellPosition = Readonly<{row: number; column: number}>;
export type RasterCellPixels = RasterCellPosition & Readonly<{pane: number; before: string; after: string}>;

export type PaneCheckpoint = Readonly<{
  pane: number;
  workload: (typeof workloadNames)[number];
  marker: string;
  witness: string;
  row: number;
  cells: readonly RasterCellPosition[];
}>;

export type PaneDeltaAssessment =
  | Readonly<{status: 'ready'; checkpoint: PaneCheckpoint}>
  | Readonly<{
      status: 'incomplete';
      pane: number;
      workload: (typeof workloadNames)[number];
      reason: string;
      retryable: boolean;
    }>;

export type PanePresentationEvidence = Readonly<{
  pane: number;
  workload: WorkloadName;
  status: 'verified' | 'incomplete';
  marker: string;
  expectedCells: readonly RasterCellPosition[];
  confirmedCells: readonly RasterCellPosition[];
  reason: string | null;
}>;

export type AttemptedPanePresentationEvidence = PanePresentationEvidence &
  Readonly<{
    attempt: number;
    elapsedMs: number;
    beforeUid: string | null;
    afterUid: string | null;
    beforeGeneration: number | null;
    afterGeneration: number | null;
    beforeHash: string | null;
    afterHash: string | null;
  }>;

/** Return the first identity change between two observations of one pane. */
export function terminalIdentityFailure(before: PaneCheckpointState, after: PaneCheckpointState) {
  if (before.uid !== after.uid) return 'Terminal UID changed';
  if (before.generation < 0 || before.generation !== after.generation) return 'Terminal generation changed';
  return null;
}

function sameMount(previous: AttemptedPanePresentationEvidence, next: AttemptedPanePresentationEvidence) {
  const uidMatches = previous.afterUid === next.beforeUid && next.beforeUid === next.afterUid;
  const generationMatches =
    previous.afterGeneration === next.beforeGeneration && next.beforeGeneration === next.afterGeneration;
  return uidMatches && generationMatches;
}

/** Keep one whole verified pair per pane; retries never combine cell evidence. */
export function retainVerifiedPaneCheckpoints(
  previous: readonly AttemptedPanePresentationEvidence[],
  current: readonly AttemptedPanePresentationEvidence[]
): AttemptedPanePresentationEvidence[] {
  const verified = new Map<number, AttemptedPanePresentationEvidence>();
  for (const item of previous) {
    if (item.status === 'verified') verified.set(item.pane, item);
  }
  return current.map((item) => {
    const retained = verified.get(item.pane);
    if (retained && sameMount(retained, item)) return retained;
    if (item.status === 'verified') verified.set(item.pane, item);
    return item;
  });
}

export type WorkloadName = (typeof workloadNames)[number];

export const paneWitnesses = [
  /[▘▝▖▗]+/u,
  /\d+(?:\.\d+)?s[^A-Za-z0-9]*box/u,
  /BAUD-CHAFA-\d+-(?:BRAILLE|QUAD|SEXTANT|LEGACY)/u,
  /[▉▊▋▌▍▎▏]+/u
] as const;

const dashboardProgressRow = 9;
const minimumChangedPixels = 4;
const minimumChangedPixelRatio = 0.04;
const materialRgbDifference = 72;

type WitnessMatch = Readonly<{row: number; text: string; column: number}>;
type PaneIndexInput = Readonly<{pane: number}>;
type EncodedPixelInput = Readonly<{encoded: string}>;
type EncodedPixelPairInput = Readonly<{before: string; after: string}>;
type PixelCountInput = Readonly<{byteLength: number}>;
type RasterInkInput = Readonly<{pixels: Buffer; background: string}>;
type IncompleteAssessmentInput = Readonly<{
  pane: number;
  workload: WorkloadName;
  reason: string;
  retryable?: boolean;
}>;
type PaneRasterResultInput = Readonly<{
  checkpoint: PaneCheckpoint;
  status: PanePresentationEvidence['status'];
  confirmedCells: readonly RasterCellPosition[];
  reason: string | null;
}>;

function lineText(lines: PaneCheckpointState['lines']) {
  return lines.map((line) => line ?? '');
}

function matchWitness(lines: readonly string[], pattern: RegExp): WitnessMatch | null {
  for (const [row, line] of lines.entries()) {
    const match = pattern.exec(line);
    if (match?.index !== undefined) {
      return {row, text: match[0], column: match.index};
    }
  }
  return null;
}

function findWorkloadMarker(before: readonly string[], after: readonly string[], pattern: RegExp): string | null {
  if (!pattern.test(before.join('\n'))) return null;
  return after.join('\n').match(pattern)?.[0] ?? null;
}

function requirePaneIndex({pane}: PaneIndexInput): WorkloadName {
  if (!Number.isInteger(pane)) throw new Error(`Unknown workload pane ${pane}`);
  if (pane < 0) throw new Error(`Unknown workload pane ${pane}`);
  if (pane >= workloadNames.length) throw new Error(`Unknown workload pane ${pane}`);
  return workloadNames[pane];
}

function incomplete({pane, workload, reason, retryable = false}: IncompleteAssessmentInput): PaneDeltaAssessment {
  return {status: 'incomplete', pane, workload, reason, retryable};
}

function changedCellPositions(before: WitnessMatch, after: WitnessMatch): RasterCellPosition[] {
  if (before.row !== after.row) return [];
  const previous = [...before.text];
  const current = [...after.text];
  const firstColumn = Math.min(before.column, after.column);
  const lastColumn = Math.max(before.column + previous.length, after.column + current.length);
  const changed: RasterCellPosition[] = [];
  for (let column = firstColumn; column < lastColumn; column++) {
    const beforeCharacter = previous[column - before.column] ?? ' ';
    const afterCharacter = current[column - after.column] ?? ' ';
    if (beforeCharacter !== afterCharacter && afterCharacter !== ' ') {
      changed.push({row: after.row, column});
    }
  }
  return changed;
}

function decodePixels({encoded}: EncodedPixelInput) {
  const pixels = Buffer.from(encoded, 'base64');
  return pixels.length > 0 && pixels.length % 4 === 0 ? pixels : null;
}

function decodeMatchingPair({before, after}: EncodedPixelPairInput) {
  const beforePixels = decodePixels({encoded: before});
  if (beforePixels === null) return null;
  const afterPixels = decodePixels({encoded: after});
  if (afterPixels === null) return null;
  if (beforePixels.length !== afterPixels.length) return null;
  return {before: beforePixels, after: afterPixels};
}

function requiredChangedPixels({byteLength}: PixelCountInput) {
  return Math.max(minimumChangedPixels, Math.ceil((byteLength / 4) * minimumChangedPixelRatio));
}

function changedPixelCount({before, after}: {before: Buffer; after: Buffer}) {
  let changed = 0;
  for (let offset = 0; offset < before.length; offset += 4) {
    const difference =
      Math.abs((before[offset] ?? 0) - (after[offset] ?? 0)) +
      Math.abs((before[offset + 1] ?? 0) - (after[offset + 1] ?? 0)) +
      Math.abs((before[offset + 2] ?? 0) - (after[offset + 2] ?? 0));
    if (difference >= materialRgbDifference) changed++;
  }
  return changed;
}

/** Example: identical encoded cells return false for a visible change. */
export function hasMaterialRasterChange(beforeEncoded: string, afterEncoded: string): boolean;
export function hasMaterialRasterChange(...args: readonly [beforeEncoded: string, afterEncoded: string]) {
  const [beforeEncoded, afterEncoded] = args;
  const pixels = decodeMatchingPair({before: beforeEncoded, after: afterEncoded});
  if (pixels === null) return false;
  return changedPixelCount(pixels) >= requiredChangedPixels({byteLength: pixels.before.length});
}

function mostCommonColour(pixels: Buffer) {
  const colours = new Map<string, number>();
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const colour = `${pixels[offset] ?? 0},${pixels[offset + 1] ?? 0},${pixels[offset + 2] ?? 0}`;
    colours.set(colour, (colours.get(colour) ?? 0) + 1);
  }

  let background: string | null = null;
  let largestCount = 0;
  for (const [colour, count] of colours) {
    if (count > largestCount) {
      background = colour;
      largestCount = count;
    }
  }
  return background;
}

function materialInkPixelCount({pixels, background}: RasterInkInput) {
  const [red, green, blue] = background.split(',').map(Number);
  let ink = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const difference =
      Math.abs((pixels[offset] ?? 0) - red) +
      Math.abs((pixels[offset + 1] ?? 0) - green) +
      Math.abs((pixels[offset + 2] ?? 0) - blue);
    if (difference >= materialRgbDifference) ink++;
  }
  return ink;
}

function hasContrastingInk(pixels: Buffer) {
  const background = mostCommonColour(pixels);
  if (background === null) return false;
  return materialInkPixelCount({pixels, background}) >= requiredChangedPixels({byteLength: pixels.length});
}

/** Example: a solid-colour cell returns false because it has no visible glyph ink. */
export function hasVisibleRasterInk(encoded: string): boolean;
export function hasVisibleRasterInk(...args: readonly [encoded: string]) {
  const [encoded] = args;
  const pixels = decodePixels({encoded});
  return pixels !== null && hasContrastingInk(pixels);
}

/** Locate a pane's existing marker and identify real terminal cells that changed. */
export function inspectPaneDelta(
  before: PaneCheckpointState,
  after: PaneCheckpointState,
  pane: number
): PaneDeltaAssessment;
export function inspectPaneDelta(
  ...args: readonly [before: PaneCheckpointState, after: PaneCheckpointState, pane: number]
) {
  const [before, after, pane] = args;
  const workload = requirePaneIndex({pane});
  const markerPattern = workloadMarkers[pane];
  const witnessPattern = paneWitnesses[pane];
  if (before.cols !== after.cols) return incomplete({pane, workload, reason: 'Terminal grid changed'});
  if (before.rows !== after.rows) return incomplete({pane, workload, reason: 'Terminal grid changed'});
  const identityFailure = terminalIdentityFailure(before, after);
  if (identityFailure) return incomplete({pane, workload, reason: identityFailure});

  const previousLines = lineText(before.lines);
  const currentLines = lineText(after.lines);
  const marker = findWorkloadMarker(previousLines, currentLines, markerPattern);
  if (!marker) return incomplete({pane, workload, reason: `Expected ${workload} marker is missing`});

  const previousWitness = matchWitness(previousLines, witnessPattern);
  if (!previousWitness) {
    return incomplete({pane, workload, reason: `No visible ${workload} content witness`, retryable: true});
  }
  const currentWitness = matchWitness(currentLines, witnessPattern);
  if (!currentWitness) {
    return incomplete({pane, workload, reason: `No visible ${workload} content witness`, retryable: true});
  }
  const cells = changedCellPositions(previousWitness, currentWitness);
  if (cells.length === 0) {
    return incomplete({pane, workload, reason: `No changing ${workload} marker cells`, retryable: true});
  }

  return {
    status: 'ready',
    checkpoint: {
      pane,
      workload,
      marker,
      witness: currentWitness.text,
      row: currentWitness.row,
      cells
    }
  };
}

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

/** Require each changing buffer cell to have matching visible captured pixels. */
export function assessPaneRaster(checkpoint: PaneCheckpoint, evidence: readonly RasterCellPixels[]) {
  if (checkpoint.cells.length === 0) {
    return result({checkpoint, status: 'incomplete', confirmedCells: [], reason: 'No changed buffer cells to verify'});
  }
  const cells = new Map(evidence.map((cell) => [`${cell.pane}:${cell.row}:${cell.column}`, cell]));
  const confirmedCells: RasterCellPosition[] = [];
  for (const expected of checkpoint.cells) {
    const measured = cells.get(`${checkpoint.pane}:${expected.row}:${expected.column}`);
    if (!measured)
      return result({
        checkpoint,
        status: 'incomplete',
        confirmedCells,
        reason: 'Missing raster measurement for a changed cell'
      });
    if (!hasVisibleRasterInk(measured.after)) {
      return result({
        checkpoint,
        status: 'incomplete',
        confirmedCells,
        reason: 'Changed buffer cell is blank in the captured raster'
      });
    }
    if (!hasMaterialRasterChange(measured.before, measured.after)) {
      return result({
        checkpoint,
        status: 'incomplete',
        confirmedCells,
        reason: 'Captured raster did not change at a changed buffer cell'
      });
    }
    confirmedCells.push(expected);
  }
  if (confirmedCells.length !== checkpoint.cells.length) {
    return result({
      checkpoint,
      status: 'incomplete',
      confirmedCells,
      reason: 'Raster cells do not match the buffer checkpoint'
    });
  }
  return result({checkpoint, status: 'verified', confirmedCells, reason: null});
}

/** Turn the existing dashboard glyph observation into the fourth pane result. */
export function assessDashboardRaster(evidence: {
  presentationMs: number | null;
  expectedCells: readonly number[];
  visibleChangedCells: readonly number[];
}) {
  const cells = evidence.expectedCells.map((column) => ({row: dashboardProgressRow, column}));
  const confirmedCells = cells.filter((cell) => evidence.visibleChangedCells.includes(cell.column));
  const checkpoint: PaneCheckpoint = {
    pane: 3,
    workload: workloadNames[3],
    marker: 'EffectRegistry Demo',
    witness: 'status progress glyphs',
    row: dashboardProgressRow,
    cells
  };
  const isVerified = evidence.presentationMs !== null && cells.length > 0 && confirmedCells.length === cells.length;
  return result({
    checkpoint,
    status: isVerified ? 'verified' : 'incomplete',
    confirmedCells,
    reason: isVerified ? null : 'Dashboard progress glyphs lack complete raster evidence'
  });
}

/** Fail the sample if any pane lacks independent state-to-raster evidence. */
export function requireCompletePresentedCheckpoints(evidence: readonly PanePresentationEvidence[]) {
  const hasOneResultPerPane = workloadNames.every(
    (workload, pane) =>
      evidence.filter((checkpoint) => checkpoint.pane === pane && checkpoint.workload === workload).length === 1
  );
  if (evidence.length !== workloadNames.length || !hasOneResultPerPane) {
    throw new Error('Expected one presented checkpoint for each of four panes');
  }
  const incomplete = evidence.filter((checkpoint) => checkpoint.status !== 'verified');
  if (incomplete.length > 0) {
    const details = incomplete.map(({workload, reason}) => `${workload}: ${reason ?? 'incomplete'}`).join('; ');
    throw new Error(`Presented checkpoint incomplete: ${details}`);
  }
}
