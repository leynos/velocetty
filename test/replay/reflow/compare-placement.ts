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
export type Checkpoint = keyof typeof fixed | 'splitter-drag';

function fixedPlacementDifferences(id: Exclude<Checkpoint, 'splitter-drag'>, frame: Frame): string[] {
  const expected = fixed[id];
  const differences: string[] = [];
  if (frame.columns !== expected.columns || frame.rows !== initialRows) differences.push('geometry');
  if (frame.cursor[0] !== expected.cursor[0] || frame.cursor[1] !== expected.cursor[1]) differences.push('cursor');
  if (frame.scrollback !== expected.scrollback) differences.push('scrollback');
  return differences;
}

export function placementDifferences(id: Checkpoint, frame: Frame): string[] {
  if (id !== 'splitter-drag') return fixedPlacementDifferences(id, frame);
  return frame.rows <= initialRows || frame.scrollback !== 0 ? ['splitter geometry or scrollback'] : [];
}

export function selectionDifferences(id: Checkpoint, selection: string): string[] {
  const shouldKeepSelection = ['primary-original', 'primary-narrow', 'primary-wide', 'primary-restored'].includes(id);
  return selection === (shouldKeepSelection ? 'abc' : '') ? [] : ['selection'];
}
