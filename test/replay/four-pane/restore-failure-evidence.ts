/** @file Persist the first incomplete restore independently of later interaction failures. */
import {createHash} from 'node:crypto';
import type {PaneFrame} from './captures';
import {retainFirst} from './retain-first';
import type {SampleEvidence} from './sample-evidence';
import type {GlyphState, SelectedGlyphEvidence} from './selected-glyph';

export type RestoreAttempt = Readonly<{
  state: readonly GlyphState[];
  frames: readonly PaneFrame[];
  evidence: readonly SelectedGlyphEvidence[];
}>;

export type RestoreFailure = Readonly<{
  step: number;
  before: readonly GlyphState[];
  attempts: readonly RestoreAttempt[];
  failure: string;
  selected: readonly SelectedGlyphEvidence[];
}>;

function validateRestoreAttempt(attempt: RestoreAttempt, index: number, selected: RestoreFailure['selected']) {
  const {state, evidence} = attempt;
  // A retry replaces only moving markers. Other panes keep the result from
  // their original observation, even if a later capture has identical scores.
  const selectedPanes = evidence.filter((item) => selected.includes(item)).map(({pane}) => pane);
  const frames = attempt.frames.map(({png, screen}, pane) => {
    const file = `attempt-${index}-pane-${pane}.png`;
    const sha256 = createHash('sha256').update(png).digest('hex');
    return {pane, file, sha256, screen};
  });
  for (const {pane, frameSha256} of evidence) {
    if (frameSha256 && frameSha256 !== frames.at(pane)?.sha256) {
      throw new Error(`Restore frame mismatch for pane ${pane} in attempt ${index}`);
    }
  }
  return {state, evidence, selectedPanes, frames};
}

/** Example: createRestoreRecorder(writer) saves only the first failed restore of this run. */
export function createRestoreRecorder(writer: SampleEvidence) {
  return retainFirst(async ({step, before, attempts, failure, selected}: RestoreFailure) => {
    // Verify every scored hash before persisting any frame or metadata.
    const saved = attempts.map((attempt, index) => validateRestoreAttempt(attempt, index, selected));
    await Promise.all(
      attempts.flatMap((attempt, index) =>
        saved[index].frames.map(({file, pane}) => writer.writeFailureFrame('restore', file, attempt.frames[pane].png))
      )
    );
    const report = {schemaVersion: 1, step, before, failure, attempts: saved};
    await writer.writeFailureReport('restore', report);
  });
}
