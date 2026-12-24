/** @file Adds per-terminal counters to privacy-safe restore events at the composition edge. */
import type {RestoreReportEvent} from './output-restore-barrier';

export type EnrichedTerminalOutputReport = RestoreReportEvent & {
  sequence: number;
  restoreCount: number;
  revealCount: number;
  timeoutCount: number;
};

export type EnrichedTerminalOutputReportSink = (event: EnrichedTerminalOutputReport) => void;

/** Adds monotonic per-terminal counters to restore events.
 * Example: createTerminalOutputReporter((event) => console.debug(event)).
 */
export function createTerminalOutputReporter(
  sink: EnrichedTerminalOutputReportSink
): (event: RestoreReportEvent) => void {
  let sequence = 0;
  let restoreCount = 0;
  let revealCount = 0;
  let timeoutCount = 0;

  return (event) => {
    if (event.kind === 'requested') restoreCount++;
    if (event.kind === 'revealed') revealCount++;
    if (event.kind === 'timeout') timeoutCount++;
    sequence++;
    sink({
      ...event,
      sequence,
      restoreCount,
      revealCount,
      timeoutCount
    });
  };
}
