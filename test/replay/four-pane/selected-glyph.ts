/** @file Compare selected terminal glyphs with an independent Canvas raster. */
import {workloadMarkers, workloadNames} from './continuity';
import {glyphMaskDice, type CapturedGlyphCell} from './glyph-mask';

export {glyphMaskDice} from './glyph-mask';
export type {CapturedGlyphCell} from './glyph-mask';

export const provisionalGlyphDiceThreshold = 0.78;

export type GlyphState = Readonly<{
  uid: string;
  generation: number;
  cols: number;
  rows: number;
  lines: readonly (string | undefined)[];
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string | number;
  fontWeightBold?: string | number;
}>;

export type SelectedGlyphProbe = Readonly<{
  pane: number;
  workload: (typeof workloadNames)[number];
  uid: string;
  generation: number;
  marker: string;
  row: number;
  column: number;
  columns: number;
  rows: number;
}>;

export type GlyphProbeSelection =
  | Readonly<{status: 'ready'; probe: SelectedGlyphProbe}>
  | Readonly<{status: 'incomplete'; pane: number; workload: (typeof workloadNames)[number]; reason: string}>;

export type GlyphCellScore = Readonly<{row: number; column: number; glyph: string; score: number}>;

export type SelectedGlyphEvidence = Readonly<{
  pane: number;
  workload: (typeof workloadNames)[number];
  uid: string | null;
  generation: number | null;
  marker: string;
  status: 'verified' | 'incomplete';
  provisional: true;
  minimumAcceptedScore: number;
  minimumScore: number | null;
  cells: readonly GlyphCellScore[];
  frameSha256: string | null;
  reason: string | null;
}>;

function workloadForPane(pane: number) {
  return workloadNames[pane] ?? workloadNames[0];
}

type MarkerLookup = Readonly<{lines: GlyphState['lines']; pane: number; requested: string | undefined}>;

type LineMarkerInput = Readonly<{line: string; pane: number; requested: string | undefined}>;

function markerInLine({line, pane, requested}: LineMarkerInput) {
  if (requested) {
    const column = line.indexOf(requested);
    return column === -1 ? null : {marker: requested, column};
  }
  // Recap rotates every quadrant every 66 ms. Its scene caption spans eight
  // frames, including the narrow scene where only seven characters fit.
  const pattern = pane === 0 ? /^(?:\d{2} )(07 comm|12 revi|03 rele)/u : workloadMarkers[pane];
  const match = pattern.exec(line);
  if (match?.[1]) return {marker: match[1], column: 3};
  return match?.index === undefined ? null : {marker: match[0], column: match.index};
}

function locateMarker({lines, pane, requested}: MarkerLookup) {
  for (const [row, line] of lines.entries()) {
    if (!line) continue;
    const match = markerInLine({line, pane, requested});
    if (match) return {...match, row};
  }
  return null;
}

function hasSingleWidthProbe(marker: string) {
  return [...marker].every((glyph) => {
    const code = glyph.codePointAt(0) ?? 0;
    return (code >= 32 && code <= 126) || (code >= 9600 && code <= 9759);
  });
}

type GlyphSelectionInput = Readonly<{state: GlyphState; pane: number; requested: string | undefined}>;

function markerFitsGrid(marker: Readonly<{row: number; column: number; marker: string}>, state: GlyphState) {
  return marker.column + [...marker.marker].length <= state.cols && marker.row < state.rows;
}

function hasAvailableFont(state: GlyphState) {
  return Boolean(state.fontFamily) && Number.isFinite(state.fontSize) && (state.fontSize ?? 0) > 0;
}

/** Select the current exact marker or report why a pane has no valid probe. */
export function selectGlyphProbe({state, pane, requested}: GlyphSelectionInput): GlyphProbeSelection {
  const workload = workloadForPane(pane);
  const marker = locateMarker({lines: state.lines, pane, requested});
  if (!marker) return {status: 'incomplete', pane, workload, reason: `No visible ${requested ?? workload} marker`};
  if (!hasSingleWidthProbe(marker.marker)) {
    return {
      status: 'incomplete',
      pane,
      workload,
      reason: 'Marker contains glyphs without a verified single-cell width'
    };
  }
  if (!markerFitsGrid(marker, state)) {
    return {status: 'incomplete', pane, workload, reason: 'Marker extends outside the visible terminal grid'};
  }
  if (!hasAvailableFont(state)) {
    return {status: 'incomplete', pane, workload, reason: 'Terminal font details are unavailable'};
  }
  return {
    status: 'ready',
    probe: {
      pane,
      workload,
      uid: state.uid,
      generation: state.generation,
      marker: marker.marker,
      row: marker.row,
      column: marker.column,
      columns: state.cols,
      rows: state.rows
    }
  };
}

type IncompleteEvidenceInput = Readonly<{
  pane: number;
  reason: string;
  probe?: SelectedGlyphProbe;
  frameSha256: string | null;
}>;

function incompleteEvidence({pane, reason, probe, frameSha256}: IncompleteEvidenceInput): SelectedGlyphEvidence {
  return {
    pane,
    workload: probe?.workload ?? workloadForPane(pane),
    uid: probe?.uid ?? null,
    generation: probe?.generation ?? null,
    marker: probe?.marker ?? '',
    status: 'incomplete',
    provisional: true,
    minimumAcceptedScore: provisionalGlyphDiceThreshold,
    minimumScore: null,
    cells: [],
    frameSha256,
    reason
  };
}

/** Match every cell in the selected marker and retain each score for later calibration. */
type SelectedGlyphAssessmentInput = Readonly<{
  probe: SelectedGlyphProbe;
  captures: readonly CapturedGlyphCell[];
  frameSha256: string | null;
}>;

function capturedAt(captures: readonly CapturedGlyphCell[], row: number, column: number, glyph: string) {
  return captures.find((cell) => cell.row === row && cell.column === column && cell.glyph === glyph);
}

/** For example, a missing column invalidates the whole sentinel. */
export function assessSelectedGlyphs({
  probe,
  captures,
  frameSha256
}: SelectedGlyphAssessmentInput): SelectedGlyphEvidence {
  const scores: GlyphCellScore[] = [];
  for (const [offset, glyph] of [...probe.marker].entries()) {
    const column = probe.column + offset;
    const capture = capturedAt(captures, probe.row, column, glyph);
    if (!capture) {
      return incompleteEvidence({
        pane: probe.pane,
        reason: `Missing captured glyph at column ${column}`,
        probe,
        frameSha256
      });
    }
    const score = glyphMaskDice({cell: capture});
    if (score === null) {
      return incompleteEvidence({
        pane: probe.pane,
        reason: `Invalid pixel mask at column ${column}`,
        probe,
        frameSha256
      });
    }
    scores.push({row: probe.row, column, glyph, score});
  }
  const minimumScore = Math.min(...scores.map(({score}) => score));
  const failing = scores.find(({score}) => score < provisionalGlyphDiceThreshold);
  return {
    pane: probe.pane,
    workload: probe.workload,
    uid: probe.uid,
    generation: probe.generation,
    marker: probe.marker,
    status: failing ? 'incomplete' : 'verified',
    provisional: true,
    minimumAcceptedScore: provisionalGlyphDiceThreshold,
    minimumScore,
    cells: scores,
    frameSha256,
    reason: failing ? `Glyph ${JSON.stringify(failing.glyph)} scored ${failing.score.toFixed(3)}` : null
  };
}

/** Keep restore evidence incomplete when a terminal was replaced or remounted. */
type GlyphIdentityInput = Readonly<{
  evidence: SelectedGlyphEvidence;
  baseline: Pick<GlyphState, 'uid' | 'generation'> | undefined;
}>;

export function requireGlyphIdentity({evidence, baseline}: GlyphIdentityInput): SelectedGlyphEvidence {
  if (!baseline) return {...evidence, status: 'incomplete', reason: 'No baseline pane identity for restore'};
  if (evidence.uid !== baseline.uid)
    return {...evidence, status: 'incomplete', reason: 'Terminal UID changed during restore'};
  if (baseline.generation < 0 || evidence.generation !== baseline.generation) {
    return {...evidence, status: 'incomplete', reason: 'Terminal generation changed during restore'};
  }
  return evidence;
}

/** Require one verified marker result for each stable workload pane. */
export function requireCompleteSelectedGlyphs(evidence: readonly SelectedGlyphEvidence[]) {
  const complete =
    evidence.length === workloadNames.length &&
    workloadNames.every(
      (workload, pane) => evidence.filter((item) => item.pane === pane && item.workload === workload).length === 1
    );
  if (!complete) return 'Expected one selected-glyph result for each of four panes';
  const incomplete = evidence.filter((item) => item.status !== 'verified');
  return incomplete.length === 0
    ? null
    : incomplete.map((item) => `${item.workload}: ${item.reason ?? 'incomplete'}`).join('; ');
}

export function missingGlyphEvidence({pane, reason}: Readonly<{pane: number; reason: string}>) {
  return incompleteEvidence({pane, reason, frameSha256: null});
}

/** Require all four panes to have returned before the next input is sent. */
export function allPanesReturnedToViewport({boxes}: Readonly<{boxes: readonly ({x: number} | null)[]}>) {
  return boxes.length === workloadNames.length && boxes.every((box) => box !== null && box.x >= 0);
}
