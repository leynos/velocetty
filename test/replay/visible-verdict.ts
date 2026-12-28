/**
 * @file Check the visible replay before the runner publishes its report.
 * run.ts uses the delivered prefix to select calibrated pictures before the
 * compositor wait. It verifies all resulting signatures before collecting metadata.
 */
import {assertDeliveredPrefix, verify} from './compare';

type References = Parameters<typeof verify>[1];
type Observed = Parameters<typeof verify>[0];

/** Example: a truncated write fails before the checkpoint can request a picture. */
export function verifyDeliveredCheckpoint(
  state: Parameters<typeof assertDeliveredPrefix>[0],
  {id, prefixSha256}: {id: string; prefixSha256: string}
) {
  assertDeliveredPrefix(state, prefixSha256, id);
}

/** Example: a cursor transition can have two calibrated pictures for one checkpoint. */
export function checkpointPictures(id: string, baseline: References) {
  const expected = baseline.find((entry) => entry.id === id);
  if (!expected) throw new Error(`Missing baseline for ${id}`);
  return [expected.signature.picture, ...(expected.hiddenCursorPicture ? [expected.hiddenCursorPicture] : [])];
}

/** Example: a stale picture rejects the pass even if the terminal cells are correct. */
export async function verifiedVisiblePass<T extends Observed>(capture: () => Promise<T>, baseline: References) {
  const samples = await capture();
  if (samples.length !== baseline.length || samples.some((sample, index) => sample.id !== baseline[index]?.id))
    throw new Error('Unexpected visible checkpoint sequence');
  verify(samples, baseline);
  return samples;
}
