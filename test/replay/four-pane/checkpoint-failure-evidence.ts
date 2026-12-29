/** @file Retain one failed pane checkpoint with its retry frames and states. */
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {interact} from './interaction';
import type {AttemptedPanePresentationEvidence, PaneCheckpointState} from './presented';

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

type PersistedFramePair = Readonly<{pane: number; before: string; after: string}>;

type PersistedAttempt = Omit<CheckpointFailureAttempt, 'beforeFrames' | 'afterFrames'> &
  Readonly<{frames: readonly PersistedFramePair[]}>;

type FailureBundle = Readonly<{
  schemaVersion: 2;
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

function requirePaneFrames(attempt: CheckpointFailureAttempt) {
  if (attempt.beforeFrames.length !== paneCount || attempt.afterFrames.length !== paneCount) {
    throw new Error(`Incomplete checkpoint attempt ${attempt.attempt} needs four pane frame pairs`);
  }
}

async function persistAttempt(folder: string, attempt: CheckpointFailureAttempt): Promise<PersistedAttempt> {
  requirePaneFrames(attempt);
  const frames: PersistedFramePair[] = [];
  for (const pane of Array.from({length: paneCount}, (_, index) => index)) {
    const before = frameName(attempt.attempt, pane, 'before');
    const after = frameName(attempt.attempt, pane, 'after');
    const beforeFrame = attempt.beforeFrames.at(pane);
    const afterFrame = attempt.afterFrames.at(pane);
    if (!beforeFrame || !afterFrame) throw new Error(`Missing frame pair for pane ${pane}`);
    await writeFile(path.join(folder, before), beforeFrame);
    await writeFile(path.join(folder, after), afterFrame);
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

async function writeFailureBundle(folder: string, input: FirstIncomplete) {
  const outputFolder = path.join(folder, 'first-incomplete-checkpoint');
  await mkdir(outputFolder, {recursive: true});
  const attempts: PersistedAttempt[] = [];
  for (const attempt of input.attempts) attempts.push(await persistAttempt(outputFolder, attempt));
  const bundle: FailureBundle = {
    schemaVersion: 2,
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
  await writeFile(path.join(outputFolder, 'metadata.json'), `${JSON.stringify(bundle, null, 2)}\n`);
}

/** Example: repeated failed samples retain only the first failure bundle for a run. */
export function createFailureRecorder(folder: string): RetainFirstIncomplete {
  return retainFirst((input: FirstIncomplete) => writeFailureBundle(folder, input));
}

/** Example: retainFirst(write) shares one pending write and permits a retry after an I/O failure. */
export function retainFirst<T>(write: (input: T) => Promise<void>): (input: T) => Promise<void> {
  let hasRecorded = false;
  let pendingWrite: Promise<void> | undefined;
  return async (input) => {
    if (hasRecorded) return;
    if (pendingWrite) return pendingWrite;
    pendingWrite = write(input);
    try {
      await pendingWrite;
      hasRecorded = true;
    } finally {
      pendingWrite = undefined;
    }
  };
}

/** Do not create evidence files for checkpoints that recover before the retry budget ends. */
export async function retainOnlyIncompleteEvidence({presentedCheckpoints, failure, retain}: RetainIncompleteInput) {
  if (presentedCheckpoints.every(({status}) => status === 'verified')) return;
  await retain(failure);
}
