/** @file Normalize OSC progress states and summarize a tab's live panes. */
import type {ProgressReport} from '@shared/types/progress';

export type {ProgressReport} from '@shared/types/progress';

/** A parser result keeps invalid input distinct from an explicit clear. */
export type ProgressUpdate =
  | Readonly<{kind: 'ignore'}>
  | Readonly<{kind: 'clear'}>
  | Readonly<{kind: 'report'; report: ProgressReport}>;

/** Example: normalizeProgress({state: 1, value: 35}) reports normal 35%. */
export function normalizeProgress(input: Readonly<{state: number; value: number}>): ProgressUpdate {
  if (!Number.isInteger(input.state) || input.state < 0 || input.state > 4) return {kind: 'ignore'};
  if (input.state === 0) return {kind: 'clear'};
  if (input.state === 1) {
    if (!Number.isInteger(input.value) || input.value < 0 || input.value > 100) return {kind: 'ignore'};
    return {kind: 'report', report: {kind: 'normal', value: input.value}};
  }
  if (input.state === 2) return {kind: 'report', report: {kind: 'error'}};
  if (input.state === 3) return {kind: 'report', report: {kind: 'indeterminate'}};
  return {kind: 'report', report: {kind: 'paused'}};
}

export type TabProgress = ProgressReport & Readonly<{paneCount: number; reportedCount: number}>;

/** Example: sameProgress({kind: 'normal', value: 35}, {kind: 'normal', value: 35}) is true. */
export function sameProgress(current: ProgressReport | null, next: ProgressReport | null): boolean {
  if (current?.kind !== next?.kind) return false;
  if (current?.kind === 'normal' && next?.kind === 'normal') return current.value === next.value;
  return true;
}

/** Example: summarizeProgress([{kind: 'normal', value: 40}]) reports 40%. */
export function summarizeProgress(reports: readonly (ProgressReport | null)[]): TabProgress | null {
  const live = reports.filter((report): report is ProgressReport => report !== null);
  if (live.length === 0) return null;
  const priority = ['error', 'paused', 'indeterminate', 'normal'] as const;
  const kind = priority.find((candidate) => live.some((report) => report.kind === candidate));
  if (!kind) return null;
  const normalValues = live.flatMap((report) => (report.kind === 'normal' ? [report.value] : []));
  const counts = {paneCount: reports.length, reportedCount: live.length};
  if (kind === 'normal') return {...counts, kind, value: Math.min(...normalValues)};
  return {...counts, kind};
}
