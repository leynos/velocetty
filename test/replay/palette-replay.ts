/**
 * @file Drive indexed colour checkpoints through injected terminal and evidence ports.
 * The restore poll uses the final ST frame and never sends terminal input.
 */
import assert from 'node:assert/strict';
import {InterruptedRestore, type recordPaletteRestore} from './palette-evidence';
import {image, frames, reset} from './palette-input';
import {
  verifyPalette,
  verifyReference,
  retainSample,
  MissingControl,
  type Frame,
  type Reading,
  type JournalledCapture
} from './palette-policy';
import {requireStableRestore, type RestoreSample, type RecordedRestoration} from './palette-restore';

type Evidence = {
  reference?: Frame;
  samplingFailure?: MissingControl['reading'];
  results: {red: Frame; blue: Frame}[];
  checkpoints: Record<string, Frame>;
  restoration: RecordedRestoration | {interrupted: true; samples: RestoreSample[]};
};

export type PalettePorts = {
  now: () => number;
  paint: (data: string) => Promise<void>;
  captureAndJournal: (id: string) => Promise<JournalledCapture>;
  persist: (sample: Reading | RestoreSample, picture: Buffer) => Promise<void>;
  sibling: () => Promise<{other: Frame; restore: () => Promise<void>}>;
  recordRestore: typeof recordPaletteRestore;
  saveRestored: (id: string) => Promise<void>;
  report: (evidence: Evidence) => Promise<void>;
};

/** Example: paintAndRecordCheckpoint(ports,'bel',frames[0]) saves the red reading before checking its control. */
export async function paintAndRecordCheckpoint(
  {paint, captureAndJournal, persist}: Pick<PalettePorts, 'paint' | 'captureAndJournal' | 'persist'>,
  id: string,
  text: string
) {
  await paint(text);
  const {reading, journalled} = await captureAndJournal(id);
  const frame = await retainSample(reading, (sample) => persist(sample, journalled.picture));
  return {recordedId: reading.id, frame};
}

async function animate(ports: PalettePorts, evidence: Evidence, passes: number) {
  const {frame: reference} = await paintAndRecordCheckpoint(ports, 'reference', image);
  evidence.reference = reference;
  verifyReference(reference);
  for (let pass = 0; pass < passes; pass++) {
    const {frame: red} = await paintAndRecordCheckpoint(ports, 'bel', frames[0]);
    const {frame: blue} = await paintAndRecordCheckpoint(ports, 'st', frames[1]);
    evidence.results.push({red, blue});
    verifyPalette(reference, red, [204, 34, 51]);
    verifyPalette(reference, blue, [34, 85, 204]);
  }
  assert.throws(() => verifyPalette(reference, reference, [204, 34, 51]));
  return reference;
}

async function checkReturn(ports: PalettePorts, evidence: Evidence, reference: Frame) {
  const {other, restore} = await ports.sibling();
  evidence.checkpoints.other = other;
  assert.deepEqual(other, reference);
  await restore();
  const expected = evidence.results.at(-1)?.blue;
  assert.ok(expected, 'Missing ST palette checkpoint');
  const observation = await ports.recordRestore(ports.captureAndJournal, expected, {
    startedAtMs: ports.now(),
    persist: ports.persist
  });
  evidence.restoration = observation;
  const restored = requireStableRestore(observation);
  const last = observation.samples.at(-1);
  assert.ok(last);
  await ports.saveRestored(last.id);
  evidence.checkpoints.restored = restored;
  verifyPalette(reference, restored, [34, 85, 204]);
  const {frame: final} = await paintAndRecordCheckpoint(ports, 'reset', reset);
  evidence.checkpoints.reset = final;
  assert.deepEqual(final, reference);
}

/** Example: a failed second poll saves the first reading and the interrupted report after cleanup. */
export async function replayPalette(ports: PalettePorts, passes: number) {
  const evidence: Evidence = {results: [], checkpoints: {}, restoration: {interrupted: true, samples: []}};
  try {
    const reference = await animate(ports, evidence, passes);
    await checkReturn(ports, evidence, reference);
  } catch (error) {
    if (error instanceof InterruptedRestore) evidence.restoration = {interrupted: true, samples: error.samples};
    if (error instanceof MissingControl) evidence.samplingFailure = error.reading;
    throw error;
  } finally {
    try {
      await ports.paint(reset);
    } finally {
      await ports.report(evidence);
    }
  }
}
