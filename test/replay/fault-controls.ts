/**
 * @file Exercise the cell and frame oracles independently after scheduled delivery.
 * run.ts uses these negative controls to show that either stale pixels or incorrect cells can independently fail a run.
 */
import {assertFrame, fingerprint, ReplayMismatch} from './compare';
import {digest} from './digest';

type ControlProbe = {
  snapshot: () => Promise<Parameters<typeof fingerprint>[0]>;
  picture: () => Promise<Buffer>;
  corruptCell: () => Promise<void>;
  paint: () => Promise<void>;
};

function rejectFault(id: string, expected: ReturnType<typeof fingerprint>, actual: ReturnType<typeof fingerprint>) {
  try {
    assertFrame(id, expected, actual);
  } catch (error) {
    if (error instanceof ReplayMismatch) return error.difference;
    throw error;
  }
  throw new Error(`Fault escaped at ${id}`);
}

/** Example: writeFinalNegativeControls(probe) must detect both a changed cell and a retained pre-write frame. */
export async function writeFinalNegativeControls({snapshot, picture, corruptCell, paint}: ControlProbe) {
  const state = await snapshot();
  const old = await picture();
  const reference = fingerprint(state, digest(old));
  await corruptCell();
  const changed = await snapshot();
  await paint();
  const fresh = await picture();
  const corrupted = rejectFault('corrupt-cell', reference, fingerprint(changed, digest(old)));
  const stale = rejectFault('stale-frame', fingerprint(changed, digest(fresh)), fingerprint(changed, digest(old)));
  if (!corrupted.cells || corrupted.picture) throw new Error('Corrupted cell escaped');
  if (stale.cells || !stale.picture) throw new Error('Stale frame escaped');
  return {corrupted, stale};
}
