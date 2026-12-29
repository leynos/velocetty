/** @file Keep restore raster checks separate from the scheduled interaction. */
import type {Surface} from './captures';
import {captureSelectedGlyphFrames, GlyphCaptureFailure, samplePanes} from './observe';
import {failedSelections} from './pane-markers';
import type {RestoreAttempt, RestoreFailure} from './restore-failure-evidence';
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

type RestorePorts = Readonly<{
  capture: (state: readonly GlyphState[]) => Promise<Pick<RestoreAttempt, 'evidence' | 'frames'>>;
  sample: () => Promise<readonly GlyphState[]>;
  retain: (failure: RestoreFailure) => Promise<void>;
}>;

/** Example: restorePorts(surface, retain) binds capture and retries to the same window. */
export function restorePorts(surface: Surface, retain: RestorePorts['retain']): RestorePorts {
  return {
    retain,
    sample: () => samplePanes(surface.page),
    capture: async (state) => {
      try {
        return await captureSelectedGlyphFrames(surface, state);
      } catch (error) {
        if (!(error instanceof GlyphCaptureFailure)) throw error;
        return {frames: error.frames, evidence: failedSelections(error.selections, error.message)};
      }
    }
  };
}

/** Example: inspectRestoredGlyphs({step, before, after}, ports) saves a failed restore before the next input. */
export async function inspectRestoredGlyphs(
  {step, before, after}: Readonly<{step: number; before: readonly GlyphState[]; after: readonly GlyphState[]}>,
  {capture, sample, retain}: RestorePorts
): Promise<RestoreGlyphEvidence> {
  const attempts: RestoreAttempt[] = [];
  const read = async (state: readonly GlyphState[]) => {
    const {evidence: selected, frames} = await capture(state);
    const evidence = selected.map((item) => requireGlyphIdentity({evidence: item, baseline: before.at(item.pane)}));
    attempts.push({state, frames, evidence});
    return evidence;
  };
  const result = await captureStableMarkers(
    () => read(after),
    async () => read(await sample())
  );
  if (result.failure) await retain({step, before, attempts, failure: result.failure, selected: result.evidence});
  return result;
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
