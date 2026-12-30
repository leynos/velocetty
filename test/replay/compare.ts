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
  if (samples.length !== baseline.length) throw new Error('Unexpected checkpoint sequence length');
  for (const [index, {id, signature}] of samples.entries()) {
    const expected = baseline.at(index);
    if (!expected || id !== expected.id) throw new Error('Unexpected checkpoint sequence at ' + id);
    // With timed chunks, 5.3 can paint the cursor before DECTCEM hides it.
    // Both calibrated images are recorded, and no other pixel drift is allowed.
    const reference =
      expected.hiddenCursorPicture === signature.picture
        ? {...expected.signature, picture: expected.hiddenCursorPicture}
        : expected.signature;
    assertFrame(id, reference, signature);
  }
}

/** Example: a completed soak cycle without its final sentinel is rejected. */
export function assertFinalSentinel<T extends {lines: readonly {text: string}[]}>(
  state: T | undefined,
  sentinel: string
): asserts state is T {
  if (
    !state?.lines
      .map((line) => line.text)
      .join('')
      .includes(sentinel)
  )
    throw new Error('Missing final sentinel');
}

/** Example: a partial writer acknowledgement cannot pass a named checkpoint. */
export function assertDeliveredPrefix(state: {writes: readonly {data: string}[]}, expectedSha256: string, id: string) {
  const delivered = Buffer.from(state.writes.map(({data}) => data).join(''));
  const sha256 = createHash('sha256').update(delivered).digest('hex');
  if (sha256 !== expectedSha256) throw new Error(`Delivery mismatch at ${id}`);
}
