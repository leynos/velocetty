/** @file Matching cells alone cannot certify palette redraws. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {digest} from '../replay/digest';
import {
  observePaletteRestore,
  requireStableRestore,
  paletteInput,
  standaloneReplay,
  retainSample,
  verifyPalette,
  sampleGrid,
  verifyReference
} from '../replay/palette-policy';

const make = (colour: number[]) => ({
  cells: [[' ', 42, -1, 0, 0]],
  pixels: [colour, colour, colour, [0, 0, 0], [16, 32, 48]]
});

test('BEL, ST and the restored palette require current colours with unchanged cells', () => {
  const reference = make([0, 215, 135]);
  for (const colour of [
    [204, 34, 51],
    [34, 85, 204],
    [34, 85, 204]
  ]) {
    const current = make(colour);
    verifyPalette(reference, current, colour);
    expect(current.pixels).toEqual([colour, colour, colour, [0, 0, 0], [16, 32, 48]]);
    expect(() => verifyPalette(reference, structuredClone(reference), colour)).toThrow();
  }
});

test('the control locates shifted cells and rejects absent or clipped grids', () => {
  const pixels = [
    [204, 34, 51],
    [204, 34, 51],
    [204, 34, 51],
    [0, 0, 0],
    [16, 32, 48]
  ];
  const row = Buffer.from(pixels.flatMap(([r, g, b]) => [b, g, r, 255]));
  expect(sampleGrid(row, 5, 1)).toEqual(pixels);
  const shifted = Buffer.concat([Buffer.alloc(8), row]);
  expect(sampleGrid(shifted, 7, 1)).toEqual(pixels);
  expect(sampleGrid(Buffer.alloc(20), 5, 1)).toBeNull();
  expect(sampleGrid(row.subarray(4), 5, 1)).toBeNull();
  const clipped = Buffer.concat([row.subarray(4), Buffer.alloc(4)]);
  expect(sampleGrid(clipped, 5, 1)).toBeNull();
});

test('fixture pins for short and stress replays retain the reviewed image and OSC terminators', () => {
  const short = Buffer.from(paletteInput(1));
  expect(digest(short)).toBe('d7766d856c045ab1bec3f4b7a984d51c410b33834d5a6308c4edab0fd46bd5b8');
  const stress = Buffer.from(paletteInput(20));
  expect(digest(stress)).toBe('b5833571ac03bf5677308f93ac6780eb22f9dc4287b217264e1efa39d784b12b');
});

test('the reference must use actual palette entries and the two fixed controls', () => {
  const green = [0, 215, 135];
  const frame = {
    cells: [
      [' ', 42, -1, false, false, true, false, false],
      [' ', 42, -1, true, false, true, false, false],
      [' ', -1, 42, false, true, false, true, false],
      [' ', -1, -1, false, false, false, false, false],
      [' ', 1_056_816, -1, false, false, false, false, true]
    ],
    pixels: [green, green, green, [0, 0, 0], [16, 32, 48]]
  };
  verifyReference(frame);
  fc.assert(
    fc.property(
      fc.integer({min: 0, max: 4}),
      fc.integer({min: 0, max: 2}),
      fc.integer({min: 1, max: 255}),
      (cell, channel, difference) => {
        const changed = structuredClone(frame);
        changed.pixels[cell] = [...changed.pixels[cell]];
        changed.pixels[cell][channel] ^= difference;
        expect(() => verifyReference(changed)).toThrow();
        expect(() => verifyPalette(frame, changed, green)).toThrow();
        const reindexed = structuredClone(frame);
        reindexed.cells[cell][1] = 42 + difference;
        expect(() => verifyPalette(frame, reindexed, green)).toThrow();
      }
    ),
    {numRuns: fastCheckRunCount(), seed: 411_343}
  );
});

const blue = {cells: [[' ', 42]], pixels: [[34, 85, 204]]};
const current = {...blue, hash: 'blue'};
const blank = {...blue, hash: 'blank', pixels: null};
const stale = {...blue, hash: 'green', pixels: [[0, 215, 135]]};

async function restoration(...frames: (typeof current | typeof blank)[]) {
  let index = 0;
  const start = 1234;
  return observePaletteRestore(
    async (id) => {
      const frame = frames.at(index++);
      if (!frame) throw new Error('Unexpected extra capture');
      return {...frame, id, captureCompletedAtMs: start + index * 250};
    },
    blue,
    {startedAtMs: start, persist: async () => {}}
  );
}

test('a blank first frame stays visible in the evidence after a delayed restoration', async () => {
  const observation = await restoration(blank, current, current);
  expect(observation).toMatchObject({firstFrameCurrent: false, delayed: true, stable: true, stableFromMs: 500});
  expect(observation.samples[0]).toMatchObject({
    id: 'restored-first',
    hash: 'blank',
    pixels: null,
    comparison: 'missing-control',
    captureCompletedAtMs: 250
  });
  expect(requireStableRestore(observation)).toEqual(blue);
});

test('two identical current screenshots confirm immediate restoration', async () => {
  const observation = await restoration(current, current);
  expect(observation).toMatchObject({firstFrameCurrent: true, delayed: false, stable: true, stableFromMs: 250});
  expect(requireStableRestore(observation)).toEqual(blue);
});

test('a transient match or different screenshot does not establish stability', async () => {
  const observation = await restoration(current, stale, {...current, hash: 'different'}, current);
  expect(observation.samples.map(({comparison}) => comparison)).toEqual([
    'current',
    'changed-pixels',
    'current',
    'current'
  ]);
  expect(observation.stable).toBe(false);
  expect(() => requireStableRestore(observation)).toThrow('did not stabilize');
});

test('persistent missing controls fail at the deadline without a recovery write', async () => {
  const observation = await restoration(blank, blank, blank, blank);
  expect(observation).toMatchObject({firstFrameCurrent: false, stable: false, stableFromMs: null});
  expect(observation.samples).toHaveLength(4);
  expect(() => requireStableRestore(observation)).toThrow('Missing true-colour control');
});

test('matching pixels with different cells never count as restored', async () => {
  const changed = {...current, cells: [[' ', 43]]};
  const observation = await restoration(changed, changed, changed, changed);
  expect(() => requireStableRestore(observation)).toThrow('changed-cells');
});

test('standalone playback restores palette, defaults, attributes and cursor', () => {
  for (const passes of [1, 20]) {
    expect(standaloneReplay(passes)).toBe(
      `${paletteInput(passes)}\x1B]104;42\x07\x1B]110\x07\x1B]111\x07\x1B[0m\x1B[?25h`
    );
  }
});

test('a missing reference control leaves the exact observation available', async () => {
  const received: unknown[] = [];
  const frame = {id: 'reference', cells: [], pixels: null, hash: 'blank', captureCompletedAtMs: 24};
  await expect(
    retainSample(frame, async (reading) => {
      received.push(reading);
    })
  ).rejects.toThrow('Missing true-colour control');
  expect(received).toEqual([frame]);
});

test('interruption of the second capture leaves a classified first sample', async () => {
  const saved: unknown[] = [];
  const first = {...blank, id: 'restored-first', captureCompletedAtMs: 1040};
  await expect(
    observePaletteRestore(
      async (id) => {
        if (id !== first.id) throw new Error('capture interrupted');
        return first;
      },
      blue,
      {
        startedAtMs: 1000,
        persist: async (sample) => {
          saved.push(sample);
        }
      }
    )
  ).rejects.toThrow('capture interrupted');
  expect(saved).toEqual([{...first, captureCompletedAtMs: 40, comparison: 'missing-control'}]);
});
