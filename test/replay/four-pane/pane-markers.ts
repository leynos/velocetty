/** @file Match each pane's selected marker to its captured pixels, including partial failures. */
import {workloadNames} from './continuity';
import type {GlyphPixelCapture} from './glyph-capture';
import {
  assessSelectedGlyphs,
  missingGlyphEvidence,
  selectGlyphProbe,
  type GlyphState,
  type GlyphProbeSelection
} from './selected-glyph';

/** Example: selectPaneMarkers(states) preserves a slot even for an unmounted pane. */
export function selectPaneMarkers(states: readonly GlyphState[], requestedMarkers?: readonly (string | undefined)[]) {
  const selections = [0, 1, 2, 3].map((pane) => {
    const state = states.at(pane);
    return state
      ? selectGlyphProbe({state, pane, requested: requestedMarkers?.at(pane)})
      : {
          status: 'incomplete' as const,
          pane,
          workload: workloadNames[pane] ?? workloadNames[0],
          reason: 'Pane state is missing'
        };
  });
  const probes = selections.flatMap((selection) => (selection.status === 'ready' ? [selection.probe] : []));
  return {selections, probes};
}

/** Example: failedSelections(selections, 'No frame') retains each probe's identity. */
export function failedSelections(selections: readonly GlyphProbeSelection[], reason: string) {
  return selections.map((selection) => {
    if (selection.status === 'incomplete') return missingGlyphEvidence(selection);
    const {pane, uid, generation, marker} = selection.probe;
    return {...missingGlyphEvidence({pane, reason}), uid, generation, marker};
  });
}

/** Example: scorePaneMarkers(selections, []) marks every requested probe incomplete. */
export function scorePaneMarkers(selections: readonly GlyphProbeSelection[], results: readonly GlyphPixelCapture[]) {
  return selections.map((selection) => {
    if (selection.status === 'incomplete') {
      return missingGlyphEvidence({pane: selection.pane, reason: selection.reason});
    }
    const captured = results.find(({pane}) => pane === selection.probe.pane);
    if (!captured?.valid) {
      const failed = missingGlyphEvidence({
        pane: selection.probe.pane,
        reason: captured?.reason ?? 'Selected glyph pixels are missing'
      });
      return {
        ...failed,
        uid: selection.probe.uid,
        generation: selection.probe.generation,
        marker: selection.probe.marker,
        frameSha256: captured?.frameSha256 ?? null
      };
    }
    return assessSelectedGlyphs({
      probe: selection.probe,
      captures: captured.cells,
      frameSha256: captured.frameSha256
    });
  });
}
