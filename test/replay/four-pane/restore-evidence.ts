/** @file Keep restore raster checks separate from the scheduled interaction. */
import type {Surface} from './captures';
import {captureSelectedGlyphEvidence, samplePanes} from './observe';
import {
  requireCompleteSelectedGlyphs,
  requireGlyphIdentity,
  type GlyphState,
  type SelectedGlyphEvidence
} from './selected-glyph';

export type RestoreGlyphEvidence = Readonly<{
  evidence: readonly SelectedGlyphEvidence[];
  failure: string | null;
  superseded: readonly SelectedGlyphEvidence[];
}>;

/** Capture selected content after restore, before a later input can force repaint. */
export async function inspectRestoredGlyphs(
  surface: Surface,
  before: readonly GlyphState[],
  after: readonly GlyphState[]
): Promise<RestoreGlyphEvidence> {
  const read = async (state: readonly GlyphState[]) => {
    const selected = await captureSelectedGlyphEvidence(surface, state);
    return selected.map((item) => requireGlyphIdentity({evidence: item, baseline: before.at(item.pane)}));
  };
  return captureStableMarkers(
    () => read(after),
    async () => read(await samplePanes(surface.page))
  );
}

type ReadMarkers = () => Promise<readonly SelectedGlyphEvidence[]>;

/** Example: retry an animated marker that changed during capture, never a scored mismatch. */
export async function captureStableMarkers(first: ReadMarkers, repeat: ReadMarkers): Promise<RestoreGlyphEvidence> {
  const superseded: SelectedGlyphEvidence[] = [];
  const evidence = [...(await first())];
  for (let attempt = 1; attempt < 4; attempt++) {
    const changed = evidence.filter((result) => result.reason === 'Buffer marker changed before raster comparison');
    if (changed.length === 0) break;
    replaceSuperseded({changed, next: await repeat(), evidence, superseded});
  }
  return {evidence, superseded, failure: requireCompleteSelectedGlyphs(evidence)};
}

function replaceSuperseded({
  changed,
  next,
  evidence,
  superseded
}: {
  changed: readonly SelectedGlyphEvidence[];
  next: readonly SelectedGlyphEvidence[];
  evidence: SelectedGlyphEvidence[];
  superseded: SelectedGlyphEvidence[];
}) {
  for (const prior of changed) {
    const replacement = next.find((result) => result.pane === prior.pane);
    if (!replacement) continue;
    superseded.push(prior);
    evidence[evidence.indexOf(prior)] = replacement;
  }
}
