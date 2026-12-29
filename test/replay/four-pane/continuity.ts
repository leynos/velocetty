/** @file Detect workloads that stop sending output while their shells survive. */

export class WorkloadStallError extends Error {}

export const workloadNames = ['recap', 'Notcurses', 'Chafa', 'dashboard'] as const;
export const workloadCommands = ['recap', 'notcurses', 'chafa', 'dashboard'] as const;
export const workloadMarkers = [/[▘▝▖▗]/u, /notcurses-demo/u, /BAUD-CHAFA-/u, /EffectRegistry Demo/u] as const;
export const workloadIdleLimitMs = 30_000;

export type WorkloadContinuity = Readonly<{lastOutputAtMs: readonly number[]}>;
type ContinuityResult = Readonly<{tracker: WorkloadContinuity; stalled: readonly (typeof workloadNames)[number][]}>;

/** Example: createWorkloadContinuity() starts with four zero-valued output times. */
export function createWorkloadContinuity(): WorkloadContinuity {
  return {lastOutputAtMs: workloadNames.map(() => 0)};
}

function isValidElapsedTime(elapsedMs: number) {
  return Number.isFinite(elapsedMs) && elapsedMs >= 0;
}

function hasInvalidByteCount(bytesSubmitted: readonly number[]) {
  return bytesSubmitted.some((bytes) => !Number.isFinite(bytes) || bytes < 0);
}

function validateProgressSample(bytesSubmitted: readonly number[], elapsedMs: number) {
  if (bytesSubmitted.length !== workloadNames.length) throw new Error('Expected progress for four workloads');
  if (!isValidElapsedTime(elapsedMs)) throw new Error('Invalid workload observation time');
  if (hasInvalidByteCount(bytesSubmitted)) throw new Error('Invalid workload byte count');
}

function validateOutputTimes(tracker: WorkloadContinuity, peakIdleMs: readonly number[]) {
  if (tracker.lastOutputAtMs.length !== workloadNames.length) {
    throw new Error('Expected one output time per workload');
  }
  if (!tracker.lastOutputAtMs.every((value) => isValidElapsedTime(value))) {
    throw new Error('Invalid workload output time');
  }
  if (peakIdleMs.length !== workloadNames.length || !peakIdleMs.every((value) => isValidElapsedTime(value))) {
    throw new Error('Expected one valid peak idle duration per workload');
  }
}

/**
 * Compute the next tracker and stalled workloads without changing the input.
 * Example: new output at 25 seconds resets only that pane's idle timer.
 */
export function nextWorkloadContinuity(
  tracker: WorkloadContinuity,
  bytesSubmitted: readonly number[],
  elapsedMs: number,
  peakIdleMs: readonly number[] = workloadNames.map(() => 0)
): ContinuityResult {
  validateOutputTimes(tracker, peakIdleMs);
  validateProgressSample(bytesSubmitted, elapsedMs);

  const lastOutputAtMs = tracker.lastOutputAtMs.map((previous, index) =>
    (bytesSubmitted[index] ?? 0) > 0 ? elapsedMs : previous
  );
  const stalled = workloadNames.filter((_name, index) => {
    const bytes = bytesSubmitted[index] ?? 0;
    const lastOutput = lastOutputAtMs[index] ?? 0;
    const idle = peakIdleMs[index] ?? 0;
    return (bytes === 0 && elapsedMs - lastOutput >= workloadIdleLimitMs) || idle >= workloadIdleLimitMs;
  });
  return {tracker: {lastOutputAtMs}, stalled};
}

/**
 * Return the next tracker, or throw when a workload exceeded its idle limit.
 * Example: assign the returned tracker before processing the next sample.
 */
export function requireWorkloadProgress(
  tracker: WorkloadContinuity,
  panes: readonly {bytesSubmitted: number; peakIdleMs: number}[],
  elapsedMs: number
): WorkloadContinuity {
  const result = nextWorkloadContinuity(
    tracker,
    panes.map(({bytesSubmitted}) => bytesSubmitted),
    elapsedMs,
    panes.map(({peakIdleMs}) => peakIdleMs)
  );
  if (result.stalled.length > 0) {
    throw new WorkloadStallError(`Workload output stalled for ${result.stalled.join(', ')}`);
  }
  return result.tracker;
}
