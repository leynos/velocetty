/** @file Check cursor, selection and PTY geometry during reflow. */
import {initialRows} from './oracle';
import type {Frame} from './oracle';

const fixed = {
  'primary-original': {columns: 12, cursor: [8, 5], scrollback: 2},
  'primary-narrow': {columns: 9, cursor: [8, 5], scrollback: 2},
  'primary-wide': {columns: 16, cursor: [8, 4], scrollback: 0},
  'primary-restored': {columns: 12, cursor: [8, 5], scrollback: 2},
  'primary-returned': {columns: 12, cursor: [8, 5], scrollback: 2},
  'alternate-original': {columns: 12, cursor: [4, 3], scrollback: 0},
  'alternate-narrow': {columns: 9, cursor: [4, 3], scrollback: 0},
  'alternate-wide': {columns: 16, cursor: [4, 3], scrollback: 0},
  'alternate-restored': {columns: 12, cursor: [4, 3], scrollback: 0}
} as const;
export type Checkpoint = keyof typeof fixed;
export type Fit = Readonly<{columns: number; rows: number}>;

function geometryDifferences(id: Checkpoint, frame: Frame, fit?: Fit): string[] {
  const expected = fixed[id];
  const differences: string[] = [];
  const rows = fit?.rows ?? initialRows;
  if (frame.columns !== expected.columns || frame.rows !== rows) differences.push('geometry');
  if (!fit) return differences;
  if (frame.columns !== fit.columns || fit.rows <= initialRows) differences.push('splitter geometry');
  return differences;
}

/** Example: a settled 12-column split has no scrollback and the sentinel on row seven. */
export function placementDifferences(id: Checkpoint, frame: Frame, fit?: Fit): string[] {
  const expected = fixed[id];
  const differences = geometryDifferences(id, frame, fit);
  const y = expected.cursor[1] + (fit ? expected.scrollback : 0);
  if (frame.cursor[0] !== expected.cursor[0] || frame.cursor[1] !== y) differences.push('cursor');
  if (frame.scrollback !== (fit ? 0 : expected.scrollback)) differences.push('scrollback');
  return differences;
}

/** For example, returning from the alternate buffer must clear the original selection. */
export function selectionDifferences(id: Checkpoint, selection: string): string[] {
  const shouldKeepSelection = ['primary-original', 'primary-narrow', 'primary-wide', 'primary-restored'].includes(id);
  return selection === (shouldKeepSelection ? 'abc' : '') ? [] : ['selection'];
}
