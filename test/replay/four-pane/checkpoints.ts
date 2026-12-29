/** @file Check complete paired samples across active workloads within the observation budget. */
import {createHash} from 'node:crypto';
import {captureRasterCellPairs, type Surface, type RasterCellRequest, type RasterCellCapture} from './captures';
import {capturePaneScreens, samplePanes} from './observe';
import type {interact, InteractionClock} from './interaction';
import {
  retainOnlyIncompleteEvidence,
  type CheckpointFailureAttempt,
  type FirstIncomplete,
  type RetainFirstIncomplete
} from './checkpoint-failure-evidence';
import {
  assessDashboardRaster,
  assessPaneRaster,
  inspectPaneDelta,
  retainVerifiedPaneCheckpoints,
  terminalIdentityFailure,
  type AttemptedPanePresentationEvidence,
  type PaneCheckpointState,
  type PanePresentationEvidence,
  type WorkloadName
} from './presented';

const rasterCheckedPanes = [0, 1, 2] as const;
const workloadRasterWaitMs = 2500;

type CheckpointRun = {
  before: PaneCheckpointState[];
  beforeFrames: Buffer[];
  response: Awaited<ReturnType<typeof interact>>;
};

export type CheckpointPorts = Readonly<{
  clock: InteractionClock;
  retainFirstIncomplete: RetainFirstIncomplete;
  sample: () => Promise<PaneCheckpointState[]>;
  captureFrames: () => Promise<Buffer[]>;
  captureCells: (requests: readonly RasterCellRequest[]) => Promise<readonly RasterCellCapture[]>;
}>;

/** Example: checkpointPorts(run, clock, retain) binds the screen and buffer reads to one runtime. */
export function checkpointPorts(
  surface: Surface,
  clock: InteractionClock,
  retainFirstIncomplete: RetainFirstIncomplete
): CheckpointPorts {
  return {
    clock,
    retainFirstIncomplete,
    sample: () => samplePanes(surface.page),
    captureFrames: () => capturePaneScreens(surface),
    captureCells: (requests) => captureRasterCellPairs(surface, requests)
  };
}

async function captureCheckpoint(input: CheckpointRun, ports: CheckpointPorts) {
  const {before} = input;
  const after = await ports.sample();
  const deltas = rasterCheckedPanes.map((pane) =>
    inspectPaneDelta(paneStateAt(before, pane), paneStateAt(after, pane), pane)
  );
  const afterFrames = await ports.captureFrames();
  const dashboardIdentityFailure = terminalIdentityFailure(paneStateAt(before, 3), paneStateAt(after, 3));
  const evidence = await presentedCheckpointEvidence(input, deltas, afterFrames, ports.captureCells);
  if (dashboardIdentityFailure) {
    const dashboard = evidence.findIndex((item) => item.pane === 3);
    const item = evidence.at(dashboard);
    if (dashboard !== -1 && item) {
      evidence[dashboard] = {...item, status: 'incomplete', reason: dashboardIdentityFailure};
    }
  }
  const invalid =
    dashboardIdentityFailure !== null || deltas.some((delta) => delta.status === 'incomplete' && !delta.retryable);
  return {after, afterFrames, evidence, invalid};
}

function frameHash(frame: Buffer | undefined) {
  return frame ? createHash('sha256').update(frame).digest('hex') : null;
}

function attemptEvidence(
  input: CheckpointRun,
  {after, afterFrames, evidence}: Awaited<ReturnType<typeof captureCheckpoint>>,
  attempt: number,
  elapsedMs: number
): AttemptedPanePresentationEvidence[] {
  return evidence.map((item) => {
    const beforeState = input.before.at(item.pane);
    const afterState = after.at(item.pane);
    return {
      ...item,
      attempt,
      elapsedMs,
      beforeUid: beforeState?.uid ?? null,
      afterUid: afterState?.uid ?? null,
      beforeGeneration: beforeState?.generation ?? null,
      afterGeneration: afterState?.generation ?? null,
      beforeHash: frameHash(input.beforeFrames.at(item.pane)),
      afterHash: frameHash(afterFrames.at(item.pane))
    };
  });
}

function assessAttempt(
  baselinePanes: PaneCheckpointState[],
  input: CheckpointRun,
  checkpoint: Awaited<ReturnType<typeof captureCheckpoint>>,
  {attempt, elapsedMs}: {attempt: number; elapsedMs: number}
) {
  const identityFailures = baselinePanes.flatMap((baseline, pane) => {
    const reason = terminalIdentityFailure(baseline, paneStateAt(checkpoint.after, pane));
    return reason ? [{pane, reason}] : [];
  });
  const current = attemptEvidence(input, checkpoint, attempt, elapsedMs).map((item) => {
    const failure = identityFailures.find(({pane}) => pane === item.pane);
    return failure ? {...item, status: 'incomplete' as const, reason: failure.reason} : item;
  });
  return {identityFailures, current};
}

/** Example: a restarting workload retries reads and retains failed evidence through an injected port. */
export async function waitForWorkloadRasterChanges(initial: CheckpointRun, ports: CheckpointPorts) {
  const {clock, retainFirstIncomplete} = ports;
  let input = initial;
  const start = clock.now();
  const rasterAttempts: FirstIncomplete['rasterAttempts'][number][] = [];
  const checkpointAttempts: CheckpointFailureAttempt[] = [];
  let presentedCheckpoints: AttemptedPanePresentationEvidence[] = [];
  let attempt = 0;
  for (;;) {
    const checkpoint = await captureCheckpoint(input, ports);
    const {after, afterFrames, invalid} = checkpoint;
    attempt++;
    const elapsedMs = clock.now() - start;
    const {identityFailures, current} = assessAttempt(initial.before, input, checkpoint, {attempt, elapsedMs});
    const sampleInvalid = invalid || identityFailures.length > 0;
    presentedCheckpoints = sampleInvalid ? current : retainVerifiedPaneCheckpoints(presentedCheckpoints, current);
    const pending = presentedCheckpoints.filter((item) => item.status !== 'verified').map((item) => item.pane);
    const retry = {attempt, elapsedMs, pending, identityFailures};
    rasterAttempts.push(retry);
    checkpointAttempts.push({
      attempt,
      elapsedMs,
      beforeState: input.before,
      afterState: after,
      beforeFrames: input.beforeFrames,
      afterFrames,
      evidence: current
    });
    // Keep the single dashboard observation while checking the other workloads independently.
    const settled = pending.every((pane) => pane === 3);
    const finished = sampleInvalid || settled;
    if (finished || elapsedMs >= workloadRasterWaitMs) {
      await retainOnlyIncompleteEvidence({
        presentedCheckpoints,
        failure: {attempts: checkpointAttempts, rasterAttempts, interaction: initial.response},
        retain: retainFirstIncomplete
      });
      return {afterState: after, presentedCheckpoints, rasterAttempts};
    }
    // Retry only reads within this sample; the caller's one input is never repeated.
    input = {response: initial.response, before: after, beforeFrames: afterFrames};
    await clock.sleep(40);
  }
}

function emptyPane(): PaneCheckpointState {
  return {uid: '', generation: -1, lines: [], cols: 0, rows: 0, webgl: false, dom: false, canvas: false};
}

function paneStateAt(states: readonly PaneCheckpointState[], pane: number) {
  return states.at(pane) ?? emptyPane();
}

function incompletePaneEvidence(pane: number, workload: WorkloadName, reason: string): PanePresentationEvidence {
  return {pane, workload, status: 'incomplete', marker: '', expectedCells: [], confirmedCells: [], reason};
}

async function presentedCheckpointEvidence(
  {before, beforeFrames, response}: CheckpointRun,
  deltas: ReturnType<typeof inspectPaneDelta>[],
  afterFrames: Buffer[],
  captureCells: CheckpointPorts['captureCells']
): Promise<PanePresentationEvidence[]> {
  const requests = deltas.flatMap((assessment) => {
    if (assessment.status !== 'ready') return [];
    const {pane, cells} = assessment.checkpoint;
    const priorState = before.at(pane);
    const priorFrame = beforeFrames.at(pane);
    const currentFrame = afterFrames.at(pane);
    if (!priorState) return [];
    if (!priorFrame || !currentFrame) return [];
    return [
      {
        pane,
        before: priorFrame,
        after: currentFrame,
        columns: priorState.cols,
        rows: priorState.rows,
        cells
      }
    ];
  });
  const captures = await captureCells(requests);
  const observed = deltas.map((assessment) => {
    if (assessment.status !== 'ready') {
      return incompletePaneEvidence(assessment.pane, assessment.workload, assessment.reason);
    }
    const capture = captures.find(({pane}) => pane === assessment.checkpoint.pane);
    if (!capture?.valid) return assessPaneRaster(assessment.checkpoint, []);
    return assessPaneRaster(assessment.checkpoint, capture.cells);
  });
  observed.push(
    assessDashboardRaster({
      presentationMs: response.presentationMs,
      expectedCells: response.progressEvidence.expectedCells,
      visibleChangedCells: response.progressEvidence.visibleChangedCells
    })
  );
  return observed;
}
