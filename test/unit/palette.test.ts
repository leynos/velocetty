/**
 * @file Check OSC 4 replay and pixel sampling without Electron.
 * Restoration must preserve the final blue checkpoint before any reset input.
 */
import {expect, test, mock} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import path from 'node:path';
import {captureAndJournalPalette} from '../replay/palette';
import {paletteReport, recordPaletteRestore} from '../replay/palette-evidence';
import {replayPalette, type PalettePorts} from '../replay/palette-replay';
import {digest} from '../replay/digest';
import {InterruptedRestore, requireStableRestore, type RestoreSample} from '../replay/palette-restore';
import {reset, frames, image, paletteInput, standaloneReplay} from '../replay/palette-input';
import {sampleGrid} from '../replay/palette-grid';
import {
  type Frame,
  type Reading,
  type RawCapture,
  retainSample,
  verifyPalette,
  verifyReference
} from '../replay/palette-policy';
import {referenceFrame, sampleRow} from './palette-fixtures';

const make = (colour: number[]) => ({
  cells: referenceFrame().cells,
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
    expect(() => verifyPalette(reference, current, colour)).not.toThrow();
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
  expect(sampleGrid(row, {width: 5, height: 1, cellWidth: 1})).toEqual({ok: true, pixels});
  const shifted = Buffer.concat([Buffer.alloc(8), row]);
  expect(sampleGrid(shifted, {width: 7, height: 1, cellWidth: 1})).toEqual({ok: true, pixels});
  expect(sampleGrid(Buffer.alloc(20), {width: 5, height: 1, cellWidth: 1})).toEqual({
    ok: false,
    reason: 'control-absent'
  });
  expect(sampleGrid(row.subarray(4), {width: 5, height: 1, cellWidth: 1})).toEqual({ok: false, reason: 'invalid-size'});
  const clipped = Buffer.concat([row.subarray(4), Buffer.alloc(4)]);
  expect(sampleGrid(clipped, {width: 5, height: 1, cellWidth: 1})).toEqual({ok: false, reason: 'control-clipped'});
});

test('fixture pins for short and stress replays retain the reviewed image and OSC terminators', () => {
  const short = Buffer.from(paletteInput(1));
  expect(digest(short)).toBe('d7766d856c045ab1bec3f4b7a984d51c410b33834d5a6308c4edab0fd46bd5b8');
  const stress = Buffer.from(paletteInput(20));
  expect(digest(stress)).toBe('b5833571ac03bf5677308f93ac6780eb22f9dc4287b217264e1efa39d784b12b');
});

test('the reference must use actual palette entries and the two fixed controls', () => {
  const frame = referenceFrame();
  const green = [0, 215, 135];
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
        reindexed.cells[cell].background = 42 + difference;
        expect(() => verifyPalette(frame, reindexed, green)).toThrow();
      }
    ),
    {numRuns: fastCheckRunCount(), seed: 411_343}
  );
});

const blue = {cells: referenceFrame().cells, pixels: [[34, 85, 204]]};
const current = {...blue, hash: 'blue'};
const blank = {...blue, hash: 'blank', pixels: null, reason: 'control-absent' as const};
const stale = {...blue, hash: 'green', pixels: [[0, 215, 135]]};

function journalled(reading: Reading) {
  const {cells, cellWidth, id, hash, captureCompletedAtMs} = reading;
  return {
    reading,
    journalled: {reading: {cells, cellWidth, id, hash, captureCompletedAtMs}, picture: Buffer.from(hash)}
  };
}

async function restoration(...frames: (typeof current | typeof blank)[]) {
  let index = 0;
  const start = 1234;
  return recordPaletteRestore(
    async (id) => {
      const frame = frames.at(index++);
      if (!frame) throw new Error('Unexpected extra capture');
      return journalled({...frame, cellWidth: 1, id, captureCompletedAtMs: start + index * 250});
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
    reason: 'control-absent',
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

test('persistent missing controls fail at the deadline', async () => {
  const observation = await restoration(blank, blank, blank, blank);
  expect(observation).toMatchObject({firstFrameCurrent: false, stable: false, stableFromMs: null});
  expect(observation.samples).toHaveLength(4);
  expect(() => requireStableRestore(observation)).toThrow('Missing true-colour control');
});

test('matching pixels with different cells never count as restored', async () => {
  const changed = {...current, cells: [{...blue.cells[0], background: 43}, ...blue.cells.slice(1)]};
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
  const frame = {
    id: 'reference',
    cells: [],
    cellWidth: 1,
    pixels: null,
    reason: 'control-absent' as const,
    hash: 'blank',
    captureCompletedAtMs: 24
  };
  await expect(
    retainSample(frame, async (reading) => {
      received.push(reading);
    })
  ).rejects.toThrow('Missing true-colour control');
  expect(received).toEqual([frame]);
});

test('interruption of the second capture leaves a classified first sample', async () => {
  const saved: RestoreSample[] = [];
  const cause = new Error('capture interrupted');
  const first = {...blank, cellWidth: 1, id: 'restored-first', captureCompletedAtMs: 1040};
  await expect(
    recordPaletteRestore(
      async (id) => {
        if (id !== first.id) throw cause;
        return journalled(first);
      },
      blue,
      {
        startedAtMs: 1000,
        persist: async (sample) => {
          saved.push(sample);
        }
      }
    )
  ).rejects.toMatchObject({
    name: 'InterruptedRestore',
    cause,
    samples: [{...first, captureCompletedAtMs: 40, comparison: 'missing-control'}]
  });
  expect(saved).toEqual([{...first, captureCompletedAtMs: 40, comparison: 'missing-control'}]);
});

for (const height of [3, 5]) {
  test(`sample two rows below the control with a bottom clamp at height ${height}`, () => {
    const target = Array.from({length: 5}, (_, x) => [x + 1, 50 + x, 100 + x]);
    const rows = Array.from({length: height}, (_, r) => sampleRow(Array.from({length: 5}, () => [210, r, 130])));
    rows[1] = sampleRow(make([1, 2, 3]).pixels);
    rows[Math.min(3, height - 1)] = sampleRow(target);
    expect(sampleGrid(Buffer.concat(rows), {width: 5, height: height, cellWidth: 1})).toEqual({
      ok: true,
      pixels: target
    });
  });
}

test('each restore poll journals its raw capture before writing the classified sample', async () => {
  const picture = Buffer.from('synthetic PNG');
  const expected = referenceFrame();
  const effects: string[] = [];
  const save = mock(async (raw: RawCapture) => {
    effects.push(`raw ${raw.reading.id}`);
  });
  const persist = mock(async (sample: RestoreSample, _picture: Buffer) => {
    effects.push(`classified ${sample.id}`);
  });
  const reader = {
    cells: async () => ({cells: expected.cells, cellWidth: 1}),
    screenshot: async () => picture,
    decode: async () => ({width: 5, height: 1, bitmap: sampleRow(expected.pixels).toString('base64')}),
    now: () => 1400
  };
  const capture = (id: string) => captureAndJournalPalette(reader, id, save);
  const recorded = await recordPaletteRestore(capture, expected, {startedAtMs: 1000, persist});
  const ids = ['restored-first', 'restored-2'];
  expect(effects).toEqual([
    'raw restored-first',
    'classified restored-first',
    'raw restored-2',
    'classified restored-2'
  ]);
  expect(save.mock.calls).toEqual(
    ids.map((id) => [
      {picture, reading: {id, cells: expected.cells, cellWidth: 1, hash: digest(picture), captureCompletedAtMs: 1400}}
    ])
  );
  expect(persist.mock.calls).toEqual(
    ids.map((id) => [
      {id, ...expected, cellWidth: 1, hash: digest(picture), captureCompletedAtMs: 400, comparison: 'current'},
      picture
    ])
  );
  expect(recorded.samples).toEqual(persist.mock.calls.map(([sample]) => sample));
});

function replayFixture() {
  const reference = referenceFrame();
  const coloured = (colour: number[]) => ({...make(colour), cells: reference.cells});
  const red = coloured([204, 34, 51]);
  const firstBlue = coloured([34, 85, 204]);
  const lastBlue = structuredClone(firstBlue);
  const writes: string[] = [];
  const reports: Parameters<PalettePorts['report']>[0][] = [];
  const queue = [reference, red, firstBlue, red, lastBlue, lastBlue, lastBlue, reference];
  const saved: string[] = [];
  const ports: PalettePorts = {
    now: () => 1000,
    paint: async (text) => {
      writes.push(text);
    },
    captureAndJournal: async (id) => {
      const frame = queue.shift();
      if (!frame) throw new Error('Unexpected read');
      return journalled({...frame, cellWidth: 1, id, captureCompletedAtMs: 1100, hash: 'png'});
    },
    sibling: async () => ({
      other: reference,
      restore: async () => {
        writes.push('restored');
      }
    }),
    persist: async (sample) => {
      saved.push(sample.id);
    },
    saveRestored: async (id) => {
      saved.push(`copy ${id}`);
    },
    report: async (report) => {
      reports.push(structuredClone(report));
    },
    recordRestore: recordPaletteRestore
  };
  return {ports, writes, saved, queue, red, reports, lastBlue};
}

test('the final ST checkpoint drives restoration before the reset and cleanup writes', async () => {
  const {ports, writes, saved, reports, lastBlue} = replayFixture();
  let source: Frame | undefined;
  ports.recordRestore = (read, expected, options) => {
    source = expected;
    return recordPaletteRestore(read, expected, options);
  };
  await replayPalette(ports, 2);
  expect(source?.pixels).toBe(lastBlue.pixels);
  expect(writes).toEqual([image, ...frames, ...frames, 'restored', reset, reset]);
  expect(saved.slice(-4)).toEqual(['restored-first', 'restored-2', 'copy restored-2', 'reset']);
  expect(reports[0].checkpoints.reset).toEqual(referenceFrame());
});

test('a stable observation still requires blue before a reset can be captured', async () => {
  const {ports, red, saved, reports} = replayFixture();
  ports.recordRestore = async (read, expected, options) => {
    const observation = await recordPaletteRestore(read, expected, options);
    for (const sample of observation.samples) sample.pixels = red.pixels;
    return observation;
  };
  await expect(replayPalette(ports, 2)).rejects.toThrow();
  expect(reports[0].checkpoints.restored).toEqual(red);
  expect(saved).not.toContain('reset');
});

test('a reset differing from the original palette fails with the final frame in the report', async () => {
  const {ports, red, queue, reports} = replayFixture();
  queue[7] = red;
  await expect(replayPalette(ports, 2)).rejects.toThrow();
  expect(reports[0].checkpoints.reset).toEqual(red);
});

test('a failed restore poll still resets the terminal and saves the interrupted evidence', async () => {
  const {ports, writes, queue} = replayFixture();
  const files = new Map<string, string>();
  const build = {
    packaged: true,
    artifact: {kind: 'app.asar', path: 'test', sha256: 'a'.repeat(64)},
    xterm: {generation: '5.3', capabilities: {hasInput: false, hasSynchronizedOutputMode: false}}
  } as const;
  const sha256 = digest(Buffer.from(paletteInput(2)));
  ports.report = paletteReport('output', {actual: 'canvas', build, sha256, contexts: 0}, async (file, text) => {
    files.set(file, text);
  });
  queue.length = 6;
  const interrupted = replayPalette(ports, 2);
  await expect(interrupted).rejects.toBeInstanceOf(InterruptedRestore);
  await expect(interrupted).rejects.toThrow('Unexpected read');
  expect(writes.slice(-2)).toEqual(['restored', reset]);
  expect(files.size).toBe(1);
  const report = JSON.parse(files.get(path.join('output', 'palette.json')) ?? '{}');
  expect(report.actual).toBe('canvas');
  expect(report.restoration).toMatchObject({
    interrupted: true,
    samples: [
      {
        id: 'restored-first',
        hash: 'png',
        cellWidth: 1,
        captureCompletedAtMs: 100,
        comparison: 'current',
        pixels: make([34, 85, 204]).pixels
      }
    ]
  });
});

test('a failed decoder leaves the original PNG and cells available before classification', async () => {
  const picture = Buffer.from('undecodable');
  const {cells} = referenceFrame();
  const save = mock(async () => {});
  const reader = {
    cells: async () => ({cells, cellWidth: 1}),
    screenshot: async () => picture,
    now: () => 1200,
    decode: async () => {
      expect(save).toHaveBeenCalledTimes(1);
      throw new Error('decoder interrupted');
    }
  };
  await expect(captureAndJournalPalette(reader, 'restored-first', save)).rejects.toThrow('decoder interrupted');
  expect(save).toHaveBeenCalledWith({
    picture,
    reading: {id: 'restored-first', cells, cellWidth: 1, hash: digest(picture), captureCompletedAtMs: 1200}
  });
});
