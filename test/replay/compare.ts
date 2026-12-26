/** @file Compare semantic state and the last presented frame independently. */
import {createHash} from 'node:crypto';

type CellState = {
  lines: readonly unknown[];
  cursor: readonly number[];
  columns: number;
  rows: number;
  buffer: string;
  scrollback: number;
};
type Fingerprint = {cells: string; picture: string};

/** Example: fingerprint(state, picture) excludes elapsed times and input segmentation. */
export function fingerprint(
  {lines, cursor, columns, rows, buffer, scrollback}: CellState,
  picture: string
): Fingerprint {
  const stable = JSON.stringify([lines, cursor, columns, rows, buffer, scrollback]);
  return {cells: createHash('sha256').update(stable).digest('hex'), picture};
}

/** Example: a stale frame yields only a presentation mismatch when cells match. */
export function mismatch(expected: Fingerprint, actual: Fingerprint) {
  return {cells: expected.cells !== actual.cells, picture: expected.picture !== actual.picture};
}
