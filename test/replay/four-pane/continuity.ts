/** @file Detect workloads that stop sending output while their shells survive. */

export class WorkloadStallError extends Error {}

export const workloadNames = ['recap', 'Notcurses', 'Chafa', 'dashboard'] as const;
export const workloadCommands = ['recap', 'notcurses', 'chafa', 'dashboard'] as const;
export const workloadMarkers = [/[▘▝▖▗]/u, /notcurses-demo/u, /BAUD-CHAFA-/u, /EffectRegistry Demo/u] as const;
export const workloadIdleLimitMs = 30_000;

type WorkloadContinuity = {lastOutputAtMs: number[]};

/** Example: recordWorkloadProgress(tracker, [12, 0, 0, 0], 30_000) names the three stalled workloads. */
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

function isWorkloadStalled(tracker: WorkloadContinuity, index: number, bytes: number, elapsedMs: number) {
  if (bytes > 0) tracker.lastOutputAtMs[index] = elapsedMs;
  return elapsedMs - (tracker.lastOutputAtMs[index] ?? 0) >= workloadIdleLimitMs;
}

/** Return panes whose xterm parser has received no workload bytes within the idle limit. */
export function recordWorkloadProgress(
  tracker: WorkloadContinuity,
  bytesSubmitted: readonly number[],
  elapsedMs: number,
  peakIdleMs: readonly number[] = workloadNames.map(() => 0)
) {
  if (peakIdleMs.length !== workloadNames.length || !peakIdleMs.every((value) => isValidElapsedTime(value))) {
    throw new Error('Expected one valid peak idle duration per workload');
  }
  validateProgressSample(bytesSubmitted, elapsedMs);
  return workloadNames.filter((_name, index) => {
    const bytes = bytesSubmitted[index] ?? 0;
    const idle = peakIdleMs[index] ?? 0;
    return isWorkloadStalled(tracker, index, bytes, elapsedMs) || idle >= workloadIdleLimitMs;
  });
}

/** Example: requireWorkloadProgress(tracker, metrics.panes, elapsed) fails on a gap within a sample. */
export function requireWorkloadProgress(
  tracker: WorkloadContinuity,
  panes: readonly {bytesSubmitted: number; peakIdleMs: number}[],
  elapsedMs: number
) {
  const stalled = recordWorkloadProgress(
    tracker,
    panes.map(({bytesSubmitted}) => bytesSubmitted),
    elapsedMs,
    panes.map(({peakIdleMs}) => peakIdleMs)
  );
  if (stalled.length > 0) throw new WorkloadStallError(`Workload output stalled for ${stalled.join(', ')}`);
}
