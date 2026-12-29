/**
 * @file Compare palette-restore.ts polling against an independent adjacent-pair search.
 * Generate readings from palette-fixtures.ts and bound the capture port so a missed
 * deadline fails the test instead of repeating the last frame indefinitely.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import type {Reading} from '../replay/palette-policy';
import {
  classifyRestore,
  compareRestore,
  pollPaletteRestore,
  requireStableRestore,
  restoreReport,
  type RestoreSample
} from '../replay/palette-restore';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {referenceFrame} from './palette-fixtures';

const expected = referenceFrame();
type Outcome = RestoreSample['comparison'];
type Capture = {outcome: Outcome; hash: string; time: number};
const generated = fc.record({
  outcome: fc.constantFrom<Outcome>('current', 'changed-pixels', 'missing-control', 'changed-cells'),
  hash: fc.constantFrom('a', 'b')
});
// Eight captures at the minimum interval exceed the one-second deadline.
// Exact divisors exercise a confirmation or a first match on its boundary.
const intervals = fc.oneof(fc.integer({min: 150, max: 500}), fc.constantFrom(200, 250, 500));

function reading({outcome, hash, time}: Capture): Reading {
  const base = {hash, id: String(time), captureCompletedAtMs: time, cellWidth: 1, cells: expected.cells};
  if (outcome === 'missing-control') return {...base, pixels: null, reason: 'control-absent'};
  if (outcome === 'changed-pixels') return {...base, pixels: expected.pixels.slice(1)};
  if (outcome === 'changed-cells') return {...base, cells: expected.cells.slice(1), pixels: expected.pixels};
  return {...base, pixels: expected.pixels};
}

function stablePair(captures: Capture[]) {
  return captures.findIndex(({outcome, hash, time}, index) => {
    const next = captures.at(index + 1);
    const candidate = time < 1000 && outcome === 'current';
    return candidate && next?.outcome === 'current' && next.hash === hash;
  });
}

async function poll(captures: Capture[]) {
  const samples: RestoreSample[] = [];
  const result = await pollPaletteRestore(async () => {
    const capture = captures.at(samples.length);
    if (!capture) throw new Error('Read beyond the deadline');
    const sample = classifyRestore(expected, reading(capture), 0);
    samples.push(sample);
    return sample;
  });
  return restoreReport(result, samples);
}

test('only consecutive current images with identical hashes and a timely first frame restore', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(generated, {minLength: 8, maxLength: 14}), intervals, async (sequence, interval) => {
      const captures = sequence.map((item, i) => ({...item, time: (i + 1) * interval}));
      const first = stablePair(captures);
      const end = first < 0 ? captures.findIndex(({time}) => time >= 1000) : first + 1;
      const report = await poll(captures);
      expect(report.samples.map(({comparison}) => comparison)).toEqual(
        sequence.slice(0, end + 1).map(({outcome}) => outcome)
      );
      expect(report.firstFrameCurrent).toBe(sequence[0].outcome === 'current');
      expect(report.stable).toBe(first >= 0);
      expect(report.stableFromMs).toBe(first < 0 ? null : captures[first].time);
      expect(report.delayed).toBe(first > 0);
      if (first >= 0) expect(requireStableRestore(report)).toEqual(expected);
      else expect(() => requireStableRestore(report)).toThrow();
    }),
    {seed: 411_346, numRuns: fastCheckRunCount()}
  );
});

test('changed cells always override missing, matching or stale pixels', () => {
  fc.assert(
    fc.property(fc.array(generated, {minLength: 1, maxLength: 12}), fc.integer({min: 0, max: 4}), (sequence, index) => {
      const cells = expected.cells.map((cell, i) => (i === index ? ['changed', ...cell.slice(1)] : cell));
      for (const item of sequence) {
        const source = reading({...item, time: 100});
        expect(compareRestore(expected, {...source, cells})).toBe('changed-cells');
      }
    }),
    {seed: 411_347, numRuns: fastCheckRunCount()}
  );
});
