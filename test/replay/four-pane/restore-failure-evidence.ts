/** @file Persist the first incomplete restore independently of later interaction failures. */
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {PaneFrame} from './captures';
import {retainFirst} from './checkpoint-failure-evidence';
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

async function persistAttempt(
  folder: string,
  attempt: RestoreAttempt,
  index: number,
  selected: RestoreFailure['selected']
) {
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
  await Promise.all(frames.map(({file, pane}) => writeFile(path.join(folder, file), attempt.frames[pane].png)));
  return {state, evidence, selectedPanes, frames};
}

/** Example: createRestoreRecorder(folder) saves only the first failed restore of this run. */
export function createRestoreRecorder(folder: string) {
  const directory = path.join(folder, 'first-incomplete-restore');
  return retainFirst(async ({step, before, attempts, failure, selected}: RestoreFailure) => {
    await mkdir(directory, {recursive: true});
    const saved = await Promise.all(
      attempts.map((attempt, index) => persistAttempt(directory, attempt, index, selected))
    );
    const report = {schemaVersion: 1, step, before, failure, attempts: saved};
    await writeFile(path.join(directory, 'metadata.json'), `${JSON.stringify(report, null, 2)}\n`);
  });
}
