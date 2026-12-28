/**
 * @file Compare semantic state and the last presented frame independently.
 * run.ts and recovery.ts use independent fingerprints so a correct parser cannot
 * hide a stale image.
 */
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

/** Preserve the failed barrier and the two independent oracles for the evidence report. */
export class ReplayMismatch extends Error {
  constructor(
    readonly checkpoint: string,
    readonly expected: Fingerprint,
    readonly actual: Fingerprint,
    readonly difference: ReturnType<typeof mismatch>
  ) {
    super(`${checkpoint} mismatch ${JSON.stringify(difference)}`);
  }
}

/** Example: assertFrame('cleanup', reference, observed) rejects stale pixels even if all cells match. */
export function assertFrame(id: string, expected: Fingerprint, actual: Fingerprint) {
  const difference = mismatch(expected, actual);
  if (difference.cells || difference.picture) throw new ReplayMismatch(id, expected, actual, difference);
}

/** Example: verify(samples, baseline) accepts only calibrated visible and hidden cursor frames. */
export function verify(
  samples: readonly {id: string; signature: Fingerprint}[],
  baseline: readonly {id: string; signature: Fingerprint; hiddenCursorPicture?: string}[]
) {
  for (const {id, signature} of samples) {
    const expected = baseline.find((sample) => sample.id === id);
    if (!expected) throw new Error(`Missing baseline for ${id}`);
    // With timed chunks, 5.3 can paint the cursor before DECTCEM hides it.
    // Both calibrated images are recorded, and no other pixel drift is allowed.
    const reference =
      expected.hiddenCursorPicture === signature.picture
        ? {...expected.signature, picture: expected.hiddenCursorPicture}
        : expected.signature;
    assertFrame(id, reference, signature);
  }
}
