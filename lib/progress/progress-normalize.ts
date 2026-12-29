/**
 * @file Convert OSC 9;4 parser states to serializable reports.
 * progress-state.ts re-exports this conversion for the progress adapter,
 * which delivers bounded updates to the session that received the report.
 */
import type {ProgressReport} from '@shared/types/progress';

/** A parser result keeps invalid input distinct from an explicit clear. */
export type ProgressUpdate =
  | Readonly<{kind: 'ignore'}>
  | Readonly<{kind: 'clear'}>
  | Readonly<{kind: 'report'; report: ProgressReport}>;

const fixedReports = new Map<number, ProgressReport>([
  [2, {kind: 'error'}],
  [3, {kind: 'indeterminate'}],
  [4, {kind: 'paused'}]
]);

function normalUpdate(value: number): ProgressUpdate {
  if (!Number.isInteger(value)) return {kind: 'ignore'};
  if (value < 0) return {kind: 'ignore'};
  if (value > 100) return {kind: 'ignore'};
  return {kind: 'report', report: {kind: 'normal', value}};
}

/** Example: normalizeProgress({state: 1, value: 35}) reports normal 35%. */
export function normalizeProgress(input: Readonly<{state: number; value: number}>): ProgressUpdate {
  if (!Number.isInteger(input.state)) return {kind: 'ignore'};
  if (input.state === 0) return {kind: 'clear'};
  if (input.state === 1) return normalUpdate(input.value);
  const report = fixedReports.get(input.state);
  return report ? {kind: 'report', report} : {kind: 'ignore'};
}
