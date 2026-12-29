/** @file Retain one failed pane checkpoint with its retry frames and states. */
import type {interact} from './interaction';
import type {AttemptedPanePresentationEvidence, PaneCheckpointState} from './presented';
import type {SampleEvidence} from './sample-evidence';
import {retainFirst} from './retain-first';

const paneCount = 4;

export type CheckpointFailureAttempt = Readonly<{
  attempt: number;
  elapsedMs: number;
  beforeState: readonly PaneCheckpointState[];
  afterState: readonly PaneCheckpointState[];
  beforeFrames: readonly Buffer[];
  afterFrames: readonly Buffer[];
  evidence: readonly AttemptedPanePresentationEvidence[];
}>;

export type FirstIncomplete = Readonly<{
  attempts: readonly CheckpointFailureAttempt[];
  rasterAttempts: readonly Readonly<{
    attempt: number;
    elapsedMs: number;
    pending: readonly number[];
    identityFailures: readonly Readonly<{pane: number; reason: string}>[];
  }>[];
  interaction: Awaited<ReturnType<typeof interact>>;
}>;

export type RetainFirstIncomplete = (input: FirstIncomplete) => Promise<void>;

type RetainIncompleteInput = Readonly<{
  presentedCheckpoints: readonly AttemptedPanePresentationEvidence[];
  failure: FirstIncomplete;
  retain: RetainFirstIncomplete;
}>;

type PersistedFramePair = Readonly<{pane: number; before: string | null; after: string | null}>;

type PersistedAttempt = Omit<CheckpointFailureAttempt, 'beforeFrames' | 'afterFrames'> &
  Readonly<{frames: readonly PersistedFramePair[]}>;

type FailureBundle = Readonly<{
  schemaVersion: 3;
  dashboardCapture: Readonly<{
    pane: 3;
    source: 'input';
    before: string;
    after: string;
    progressEvidence: FirstIncomplete['interaction']['progressEvidence'];
  }>;
  interaction: FirstIncomplete['interaction'];
  attempts: readonly PersistedAttempt[];
  rasterAttempts: FirstIncomplete['rasterAttempts'];
}>;

function frameName(attempt: number, pane: number, edge: 'before' | 'after') {
  return `attempt-${String(attempt).padStart(3, '0')}-pane-${pane}-${edge}.png`;
}

async function persistFrame(writer: SampleEvidence, name: string, frame: Buffer | undefined) {
  // A probe can fail before either screenshot. Preserve its slot and all later attempts.
  if (!frame) return null;
  await writer.writeFailureFrame('checkpoint', name, frame);
  return name;
}

async function persistAttempt(writer: SampleEvidence, attempt: CheckpointFailureAttempt): Promise<PersistedAttempt> {
  const frames: PersistedFramePair[] = [];
  for (let pane = 0; pane < paneCount; pane++) {
    const before = await persistFrame(
      writer,
      frameName(attempt.attempt, pane, 'before'),
      attempt.beforeFrames.at(pane)
    );
    const after = await persistFrame(writer, frameName(attempt.attempt, pane, 'after'), attempt.afterFrames.at(pane));
    frames.push({pane, before, after});
  }
  const details: Omit<CheckpointFailureAttempt, 'beforeFrames' | 'afterFrames'> = {
    attempt: attempt.attempt,
    elapsedMs: attempt.elapsedMs,
    beforeState: attempt.beforeState,
    afterState: attempt.afterState,
    evidence: attempt.evidence
  };
  return {...details, frames};
}

async function writeFailureBundle(writer: SampleEvidence, input: FirstIncomplete) {
  const attempts: PersistedAttempt[] = [];
  for (const attempt of input.attempts) attempts.push(await persistAttempt(writer, attempt));
  const bundle: FailureBundle = {
    schemaVersion: 3,
    dashboardCapture: {
      pane: 3,
      source: 'input',
      before: `../input-${input.interaction.step}-before.png`,
      after: `../input-${input.interaction.step}-after.png`,
      progressEvidence: input.interaction.progressEvidence
    },
    interaction: input.interaction,
    attempts,
    rasterAttempts: input.rasterAttempts
  };
  await writer.writeFailureReport('checkpoint', bundle);
}

/** Example: createFailureRecorder(writer) retains only the first failed bundle. */
export function createFailureRecorder(writer: SampleEvidence): RetainFirstIncomplete {
  return retainFirst((input: FirstIncomplete) => writeFailureBundle(writer, input));
}

/** Do not create evidence files for checkpoints that recover before the retry budget ends. */
export async function retainOnlyIncompleteEvidence({presentedCheckpoints, failure, retain}: RetainIncompleteInput) {
  if (presentedCheckpoints.every(({status}) => status === 'verified')) return;
  await retain(failure);
}
