/** @file Assess initial and restored startup sentinels before run.ts saves and asserts the result. */
import type {PaneCheckpointState} from './presented';
import {requirePanes} from './qualification';
import {requireCompleteSelectedGlyphs, requireGlyphIdentity, type SelectedGlyphEvidence} from './selected-glyph';

type StartupReadings = Readonly<{
  state: PaneCheckpointState[];
  contexts: number;
  captured: SelectedGlyphEvidence[];
  baseline: readonly {uid: string; generation: number}[] | undefined;
}>;

function stateFailure(state: PaneCheckpointState[], contexts: number) {
  try {
    requirePanes(state, contexts);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error.message;
  }
  const lost = state.findIndex((pane, index) => !pane.lines.includes(`PANE-${index}-OK`));
  return lost === -1 ? null : `Lost sentinel: ${lost}`;
}

/** Example: assessStartup(readings) keeps the glyph results even when a pane lost its marker. */
export function assessStartup({state, contexts, captured, baseline}: StartupReadings) {
  const glyphs = baseline
    ? captured.map((evidence) => requireGlyphIdentity({evidence, baseline: baseline.at(evidence.pane)}))
    : captured;
  const glyphFailure = requireCompleteSelectedGlyphs(glyphs);
  const failure =
    stateFailure(state, contexts) ?? (glyphFailure ? `Selected marker raster incomplete: ${glyphFailure}` : null);
  return {glyphs, failure};
}

/** Example: assertStartup(assessment) throws the first failure after recording the images. */
export function assertStartup({failure}: ReturnType<typeof assessStartup>) {
  if (failure) throw new Error(failure);
}
