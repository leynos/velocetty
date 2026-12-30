/**
 * @file Demonstrate independent failure of the parser and presentation oracles.
 * Drive writer.ts and recovery.ts with deterministic inputs to catch timing and
 * decision errors without launching Electron.
 */
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {repeatSoak} from '../replay/soak';
import {writeSchedule} from '../replay/writer';
import {restoreAndSample, recoveryDecision} from '../replay/recovery';
import {assertPacing, type Emission, parseEmissions} from '../replay/protocol';
import {test, expect} from 'bun:test';
import {assertFrame, assertFinalSentinel, fingerprint, mismatch, verify, ReplayMismatch} from '../replay/compare';
import {cuts, previousDeadline, remainingDelay} from '../replay/schedule';
import {digest} from '../replay/digest';
import {captureUntilCurrent, isDelayedFrame} from '../replay/frames';
import {assertPressure} from '../replay/recovery-verdict';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';

test('a wrong cell and a stale frame fail independently', () => {
  const state = {lines: [['a', 1]], cursor: [1, 0], columns: 12, rows: 4, buffer: 'normal', scrollback: 0};
  const reference = fingerprint(state, 'current');
  expect(mismatch(reference, fingerprint({...state, lines: [['b', 1]]}, 'current'))).toEqual({
    cells: true,
    picture: false
  });
  expect(mismatch(reference, fingerprint(state, 'stale'))).toEqual({cells: false, picture: true});
});

const expand = (chunks: typeof manifest.chunks) =>
  chunks.flatMap(({length, offset, atMs}) => Array.from({length}, (_, index) => [offset + index, atMs]));

test('checkpoint pauses preserve every scheduled byte and timestamp, including a straddling write', () => {
  let start = 0;
  const pieces = manifest.expectedCheckpoints.flatMap(({byteOffset}) => {
    const range = cuts(manifest.chunks, start, byteOffset);
    start = byteOffset;
    return range;
  });
  expect(pieces).toHaveLength(manifest.chunks.length + 1);
  expect(expand(pieces)).toEqual(expand(manifest.chunks));
  expect(pieces).toContainEqual({offset: 100, length: 2, atMs: 200});
});

test('the writer preserves the interval across a checkpoint pause', () => {
  const chunks = [
    {offset: 0, length: 2, atMs: 40},
    {offset: 2, length: 2, atMs: 44}
  ];
  expect(chunks[1]?.atMs - previousDeadline(chunks, 2)).toBe(4);
  expect(remainingDelay(44, previousDeadline(chunks, 2), 0)).toBe(4);
  expect(remainingDelay(44, previousDeadline(chunks, 2), 5)).toBe(0);
  expect(previousDeadline(chunks, 0)).toBe(0);
});

test('pacing rejects an interval jump even when both absolute drifts are allowed', () => {
  const emissions = [
    {offset: 0, length: 1, atMs: 40, sentMs: 38},
    {offset: 1, length: 1, atMs: 44, sentMs: 61}
  ];
  expect(emissions.map(({atMs, sentMs}) => sentMs - atMs)).toEqual([-2, 17]);
  expect(() => assertPacing(emissions, 0)).toThrow('timing mismatch');
});

test('frame capture stops at the first accepted picture or the twelfth read', async () => {
  const stale = Buffer.from('stale');
  const current = Buffer.from('current');
  let reads = 0;
  const settled = await captureUntilCurrent(async () => (++reads < 3 ? stale : current), [digest(current)]);
  expect(settled).toMatchObject({first: stale, latest: current, delayed: true, attempts: 3, picture: digest(current)});
  expect(reads).toBe(3);

  reads = 0;
  const delayed = await captureUntilCurrent(async () => {
    reads += 1;
    return stale;
  }, [digest(current)]);
  expect(delayed).toMatchObject({first: stale, latest: stale, delayed: true, attempts: 12, picture: digest(stale)});
  expect(reads).toBe(12);
});

test('the soak sentinel must appear in the completed terminal lines', () => {
  expect(() => assertFinalSentinel({lines: [{text: 'READY '}, {text: 'DONE'}]}, 'READY DONE')).not.toThrow();
  expect(() => assertFinalSentinel({lines: [{text: 'READY'}]}, 'DONE')).toThrow('Missing final sentinel');
  expect(() => assertFinalSentinel(undefined, 'DONE')).toThrow('Missing final sentinel');
});

test('both calibrated cursor images count as promptly presented', () => {
  expect(isDelayedFrame('hidden', ['visible', 'hidden'])).toBe(false);
  expect(isDelayedFrame('visible', ['visible', 'hidden'])).toBe(false);
  expect(isDelayedFrame('stale', ['visible', 'hidden'])).toBe(true);
});

test('the writer refuses disjoint schedules or a missing tail', () => {
  expect(() => cuts([{offset: 1, length: 2, atMs: 0}], 0, 3)).toThrow('Non-contiguous');
  expect(() => cuts([], 0, 2)).toThrow('Incomplete');
});

test('one-slot pressure needs two visible panes, an eviction and actual recovery', () => {
  const report = {
    mode: 'over-pool' as const,
    panes: 2,
    contexts: 1,
    restoredContexts: 1,
    counts: [1, 0, 1],
    evictions: 1
  };
  expect(() => assertPressure(report)).not.toThrow();
  for (const fault of [{panes: 1}, {contexts: 0}, {counts: [1, 2, 1]}, {restoredContexts: 0}, {evictions: 0}]) {
    expect(() => assertPressure({...report, ...fault})).toThrow();
  }
});

test('failed frames carry both signatures into the JSON evidence', () => {
  const expected = {cells: 'normal', picture: 'current'};
  const actual = {cells: 'normal', picture: 'stale'};
  expect(() => assertFrame('cleanup', expected, expected)).not.toThrow();
  try {
    assertFrame('cleanup', expected, actual);
    throw new Error('Stale picture accepted');
  } catch (error) {
    expect(error).toBeInstanceOf(ReplayMismatch);
    const serialized = JSON.stringify(error);
    expect(JSON.parse(serialized)).toEqual({
      checkpoint: 'cleanup',
      expected,
      actual,
      difference: {cells: false, picture: true}
    });
  }
});

for (const mode of ['hidden', 'minimized'] as const) {
  test(`${mode} recovery needs no eviction in a single pane`, () => {
    expect(() =>
      assertPressure({mode, panes: 1, contexts: 1, restoredContexts: 1, counts: [1, 0, 1], evictions: 0})
    ).not.toThrow();
  });
}

test('verification accepts either calibrated cursor image without relaxing the cell oracle', () => {
  const id = 'start';
  const signature = {cells: 'same', picture: 'visible'};
  const baseline = [{id, signature, hiddenCursorPicture: 'hidden'}];
  const check = (picture: string, cells = 'same') => verify([{id, signature: {cells, picture}}], baseline);
  expect(() => check('visible')).not.toThrow();
  expect(() => check('hidden')).not.toThrow();
  expect(() => check('hidden', 'wrong')).toThrow(ReplayMismatch);
  expect(() => check('unrelated')).toThrow(ReplayMismatch);
  expect(() => verify([{id, signature}], [])).toThrow('Missing baseline');
});

test('the acknowledgement must describe every scheduled write in order', () => {
  const requested = [{offset: 0, length: 1, atMs: 0}];
  const emitted = {...requested[0], sentMs: 0.2};
  const parse = (rows: unknown[]) => parseEmissions(JSON.stringify(rows), requested);
  expect(parse([emitted])).toEqual([emitted]);
  expect(() => parse([])).toThrow('count mismatch');
  for (const fault of [{offset: 1}, {length: 2}, {atMs: 1}, {sentMs: -1}]) {
    expect(() => parse([{...emitted, ...fault}])).toThrow('mismatch');
  }
});

test('soak persists complete cycles through the deadline, including save time', async () => {
  let clock = 100;
  const saved: number[][] = [];
  await repeatSoak(
    () => clock,
    10,
    async (elapsed) => {
      clock += 4;
      return elapsed();
    },
    async (runs) => {
      saved.push([...runs]);
      clock += 1;
    }
  );
  expect(saved).toEqual([[4], [4, 9]]);
});

const options = {numRuns: fastCheckRunCount(), seed: 3_422_026};
const writes = fc.array(fc.record({length: fc.integer({min: 1, max: 10}), atMs: fc.nat(1000)}), {
  minLength: 2,
  maxLength: 20
});
const checkpoints = fc.uniqueArray(fc.integer({min: 1, max: 200}), {maxLength: 24});

test('ordered checkpoint partitions preserve all bytes, times and non-empty intersections', () => {
  fc.assert(
    fc.property(writes, checkpoints, fc.nat(), (entries, points, index) => {
      let total = 0;
      const chunks = entries.map(({length, atMs}) => {
        const offset = total;
        total += length;
        return {offset, length, atMs};
      });
      const barriers = points.filter((point) => point < total).toSorted((a, b) => a - b);
      const starts = [0, ...barriers];
      const pieces = [...barriers, total].flatMap((end, i) => cuts(chunks, starts[i], end));
      const boundaries = new Set([...barriers, ...chunks.map(({offset, length}) => offset + length)]);
      expect(pieces).toHaveLength(boundaries.size);
      expect(expand(pieces)).toEqual(expand(chunks));
      const broken = 1 + (index % (chunks.length - 1));
      for (const delta of [-1, 1]) {
        const damaged = chunks.map((chunk, i) => (i === broken ? {...chunk, offset: chunk.offset + delta} : chunk));
        expect(() => cuts(damaged, 0, total + 1)).toThrow('Non-contiguous chunk schedule');
      }
    }),
    options
  );
});

test('every checkpoint resumes the fixture clock after arbitrary host pauses', async () => {
  const scheduled = fc.array(fc.record({length: fc.integer({min: 1, max: 8}), gap: fc.nat({max: 30})}), {
    minLength: 1,
    maxLength: 8
  });
  const pauseDurations = fc.array(fc.nat({max: 200}), {maxLength: 12});
  await fc.assert(
    fc.asyncProperty(scheduled, checkpoints, pauseDurations, async (entries, points, pauses) => {
      let total = 0;
      let atMs = 0;
      const chunks = entries.map(({length, gap}) => {
        atMs += gap;
        const chunk = {offset: total, length, atMs};
        total += length;
        return chunk;
      });
      const barriers = points.filter((point) => point < total).toSorted((a, b) => a - b);
      let start = 0;
      let clock = 100;
      for (const [index, end] of [...barriers, total].entries()) {
        const previousAtMs = previousDeadline(chunks, start);
        const pieces = cuts(chunks, start, end);
        const emitted: Emission[] = [];
        await writeSchedule(
          {chunks: pieces, previousAtMs},
          {
            now: () => clock,
            sleep: async (ms) => {
              clock += ms;
            },
            write: (_, length) => length,
            emit: (sample) => emitted.push(sample)
          }
        );
        expect(emitted.map(({sentMs}) => sentMs)).toEqual(emitted.map(({atMs}) => atMs - previousAtMs));
        expect(() => assertPacing(emitted, previousAtMs)).not.toThrow();
        clock += pauses[index] ?? 0;
        start = end;
      }
    }),
    options
  );
});

const writeSizes = fc.array(fc.nat());
const states = fc.record({
  lines: fc.array(fc.string(), {maxLength: 10}),
  cursor: fc.tuple(fc.nat(500), fc.nat(500)),
  columns: fc.integer({min: 1, max: 500}),
  rows: fc.integer({min: 1, max: 500}),
  buffer: fc.string(),
  scrollback: fc.nat(5000)
});

test('a short PTY write rejects before its acknowledgement', async () => {
  const emissions: Emission[] = [];
  await expect(
    writeSchedule(
      {chunks: [{offset: 0, length: 3, atMs: 0}], previousAtMs: 0},
      {
        now: () => 0,
        sleep: async () => {},
        write: () => 2,
        emit: (sample) => emissions.push(sample)
      }
    )
  ).rejects.toThrow('Short PTY write');
  expect(emissions).toEqual([]);
});

test('fingerprints separate cell state, picture and incidental timing and segmentation', () => {
  fc.assert(
    fc.property(states, fc.string(), fc.nat(), writeSizes, (state, picture, elapsedMs, writes) => {
      const reference = fingerprint(state, picture);
      for (const change of [
        {lines: [...state.lines, '']},
        {cursor: [state.cursor[0] + 1, state.cursor[1]]},
        {columns: state.columns + 1},
        {rows: state.rows + 1},
        {buffer: `${state.buffer}!`},
        {scrollback: state.scrollback + 1}
      ]) {
        expect(mismatch(reference, fingerprint({...state, ...change}, picture))).toEqual({cells: true, picture: false});
      }
      expect(mismatch(reference, fingerprint(state, `${picture}!`))).toEqual({cells: false, picture: true});
      const timed = {...state, elapsedMs, writes};
      expect(fingerprint(timed, picture)).toEqual(reference);
    }),
    options
  );
});

test('writer emits on the fixture clock across a real checkpoint and a split write', async () => {
  for (const start of [21, 100]) {
    const previousAtMs = previousDeadline(manifest.chunks, start);
    const chunks = cuts(manifest.chunks, start, start + 10);
    const delays: number[] = [];
    const emissions: Emission[] = [];
    const writes: number[] = [];
    let clock = 500;
    await writeSchedule(
      {chunks, previousAtMs},
      {
        now: () => clock,
        sleep: async (ms) => {
          delays.push(ms);
          clock += ms;
        },
        write: (offset, length) => {
          writes.push(offset);
          return length;
        },
        emit: (sample) => emissions.push(sample)
      }
    );
    expect(writes).toEqual(chunks.map(({offset}) => offset));
    expect(delays).toEqual(Array.from({length: chunks.length - (start === 100 ? 1 : 0)}, () => 4));
    expect(emissions.map(({sentMs}) => sentMs)).toEqual(chunks.map(({atMs}) => atMs - previousAtMs));
    expect(() => assertPacing(emissions, previousAtMs)).not.toThrow();
    expect(() => assertPacing(emissions, 0)).toThrow('timing mismatch');
    expect(() =>
      assertPacing(
        emissions.map((chunk) => ({...chunk, sentMs: 0})),
        previousAtMs
      )
    ).toThrow('timing mismatch');
    expect(() =>
      assertPacing(
        emissions.map((chunk) => ({...chunk, sentMs: chunk.sentMs + 18})),
        previousAtMs
      )
    ).toThrow('timing mismatch');
  }
});

test('sampling starts before the restore action completes its fit debounce', async () => {
  const order: string[] = [];
  const result = await restoreAndSample(
    async () => {
      order.push('restore');
      await Promise.resolve();
      order.push('fitted');
    },
    async () => {
      order.push('sample');
      return [17];
    },
    async () => {
      order.push('parser');
    }
  );
  expect(order).toEqual(['restore', 'sample', 'parser', 'fitted']);
  expect(result).toEqual([17]);
});

test('first observed current image is independent of the settled comparison', () => {
  const expected = {cells: 'cells', picture: 'current'};
  const stale = {hash: 'old', elapsed: 8};
  const current = {hash: 'current', elapsed: 16};
  expect(recoveryDecision(expected, expected, [stale])).toEqual({
    latency: null,
    firstCurrentSample: null,
    difference: {cells: false, picture: false}
  });
  expect(
    recoveryDecision(expected, {cells: 'bad', picture: 'stale'}, [stale, current, {...current, elapsed: 30}])
  ).toEqual({latency: 16, firstCurrentSample: 1, difference: {cells: true, picture: true}});
});

test('presentation commands precede each capture and the reader only supplies bytes', async () => {
  const order: string[] = [];
  const fresh = Buffer.from('fresh');
  const pictures = [Buffer.from('stale'), fresh];
  const frame = await captureUntilCurrent(
    async () => {
      order.push('read');
      return pictures.shift() ?? Buffer.alloc(0);
    },
    [digest(fresh)],
    async () => {
      order.push('paint');
    }
  );
  expect(frame.attempts).toBe(2);
  expect(order).toEqual(['paint', 'read', 'paint', 'read']);
});
