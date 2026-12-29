/**
 * @file Compare session reports and summarize live panes for a tab.
 * lib/selectors/tab-strip.ts computes the summary. typings/hyper.d.ts uses
 * TabProgress for the UI contract. This module also re-exports the parser
 * conversion and update type defined in progress-normalize.ts.
 */
import type {ProgressReport} from '@shared/types/progress';

export type {ProgressReport} from '@shared/types/progress';
export {normalizeProgress} from './progress-normalize';
export type {ProgressUpdate} from './progress-normalize';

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
