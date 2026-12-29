/**
 * @file Drive indexed colour checkpoints through injected terminal and evidence ports.
 * The restore poll uses the final ST frame and never sends terminal input.
 */
import assert from 'node:assert/strict';
import {
  image,
  frames,
  reset,
  verifyPalette,
  verifyReference,
  requireStableRestore,
  retainSample,
  type Frame,
  type Reading,
  type RestoreSample,
  type PaletteCapture,
  type observePaletteRestore
} from './palette-policy';

type Restoration = Awaited<ReturnType<typeof observePaletteRestore>>;
type Evidence = {
  reference?: Frame;
  results: {red: Frame; blue: Frame}[];
  checkpoints: Record<string, Frame>;
  restoration: Restoration | {interrupted: true; samples: RestoreSample[]};
};

export type PalettePorts = {
  now: () => number;
  paint: (data: string) => Promise<void>;
  capture: (id: string) => Promise<PaletteCapture>;
  persist: (sample: Reading | RestoreSample, picture: Buffer) => Promise<void>;
  sibling: () => Promise<{other: Frame; restore: () => Promise<void>}>;
  observe: typeof observePaletteRestore;
  saveRestored: (id: string) => Promise<void>;
  report: (evidence: Evidence) => Promise<void>;
};

/** Example: checkpoint(ports,'bel',frames[0]) saves the red reading before checking its control. */
export async function checkpoint(
  {paint, capture, persist}: Pick<PalettePorts, 'paint' | 'capture' | 'persist'>,
  id: string,
  text: string
) {
  await paint(text);
  const {reading, picture} = await capture(id);
  return retainSample(reading, (sample) => persist(sample, picture));
}

async function animate(ports: PalettePorts, evidence: Evidence, passes: number) {
  const reference = await checkpoint(ports, 'reference', image);
  evidence.reference = reference;
  verifyReference(reference);
  for (let pass = 0; pass < passes; pass++) {
    const red = await checkpoint(ports, 'bel', frames[0]);
    const blue = await checkpoint(ports, 'st', frames[1]);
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
  const retained = evidence.restoration.samples;
  const observation = await ports.observe(ports.capture, expected, {
    startedAtMs: ports.now(),
    persist: async (sample, picture) => {
      retained.push(sample);
      await ports.persist(sample, picture);
    }
  });
  evidence.restoration = observation;
  const restored = requireStableRestore(observation);
  const last = observation.samples.at(-1);
  assert.ok(last);
  await ports.saveRestored(last.id);
  evidence.checkpoints.restored = restored;
  verifyPalette(reference, restored, [34, 85, 204]);
  const final = await checkpoint(ports, 'reset', reset);
  evidence.checkpoints.reset = final;
  assert.deepEqual(final, reference);
}

/** Example: a failed second poll saves the first reading and the interrupted report after cleanup. */
export async function replayPalette(ports: PalettePorts, passes: number) {
  const evidence: Evidence = {results: [], checkpoints: {}, restoration: {interrupted: true, samples: []}};
  try {
    const reference = await animate(ports, evidence, passes);
    await checkReturn(ports, evidence, reference);
  } finally {
    try {
      await ports.paint(reset);
    } finally {
      await ports.report(evidence);
    }
  }
}
