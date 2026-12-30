/**
 * @file Exercise frame boundaries in Termflix and Notcurses replay.
 * Generate interrupted writes, repeated screens and varying sample times.
 */
import {isDeepStrictEqual} from 'node:util';
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../../testUtils/fast-check-runs';
import {completeFrames} from '../../replay/graphics/termflix-frames';
import {
  appendDistinctFrame,
  validateCapture,
  notcursesSampleIntervalMs,
  type NotcursesCaptureFrame
} from '../../replay/graphics/notcurses-capture';

const options = {numRuns: fastCheckRunCount()};
const preamble = '\x1B[?1049h\x1B[?25l';
const start = '\x1B[?2026h';
const end = '\x1B[?2026l';
const update = `${start}\x1B[38;5;123mX\x1B[0m${end}`;

test('only complete synchronized updates form valid Termflix prefixes', () => {
  const stream = Buffer.from(preamble + update.repeat(19));
  fc.assert(
    fc.property(fc.integer({min: 0, max: stream.length}), (cut) => {
      const count = (cut - preamble.length) / update.length;
      const read = () => completeFrames(stream.subarray(0, cut), Math.max(1, Math.ceil(count)));
      if (Number.isInteger(count) && count > 0) expect(read().join('')).toBe(stream.subarray(0, cut).toString());
      else expect(read).toThrow('Incomplete Termflix frame');
    }),
    options
  );
});

test('cleanup after an interrupted colour cannot finish the next frame', () => {
  fc.assert(
    fc.property(fc.integer({min: 0, max: 18}), fc.integer({min: 1, max: 10}), (count, cut) => {
      const partial = '\x1B[38;5;123m'.slice(0, cut);
      const stream = Buffer.from(preamble + update.repeat(count) + start + partial + end);
      expect(() => completeFrames(stream, count + 1)).toThrow(`Incomplete Termflix frame ${count + 1}`);
    }),
    options
  );
});

test('deduplication retains the first sample of each run and the final screen', () => {
  const screenName = fc.constantFrom('keller', 'grid', 'mojibake');
  fc.assert(
    fc.property(fc.array(screenName), (screens) => {
      const retained: NotcursesCaptureFrame[] = [];
      const input = screens.map((text, elapsedMs) => ({rows: ['header', text], elapsedMs}));
      for (const sample of input) appendDistinctFrame(retained, sample);
      expect(retained).toEqual(input.filter((sample, i) => !isDeepStrictEqual(sample.rows, input[i - 1]?.rows)));
      expect(retained.at(-1)?.rows).toEqual(input.at(-1)?.rows);
    }),
    options
  );
});

test('timestamps may repeat but any descending pair invalidates the capture', () => {
  const intervals = fc.array(fc.nat({max: 5000}), {minLength: 3, maxLength: 15});
  fc.assert(
    fc.property(intervals, fc.nat(), (deltas, position) => {
      let elapsedMs = 1;
      const frames = deltas.map((delta) => {
        elapsedMs += delta;
        return {elapsedMs, rows: Array.from({length: 45}, () => 'BAUD-KMUG-DONE')};
      });
      const capture = {selection: 'kmug' as const, sampleIntervalMs: notcursesSampleIntervalMs, frames};
      validateCapture(capture);
      const index = position % (frames.length - 1);
      frames[index + 1].elapsedMs = frames[index].elapsedMs - 1;
      expect(() => validateCapture(capture)).toThrow('must be ordered');
    }),
    options
  );
});

test('a reset and closing marker cannot replace the opening Termflix marker', () => {
  const unprefixed = update.slice(start.length);
  const stream = Buffer.from(preamble + update + unprefixed + update);
  expect(() => completeFrames(stream, 3)).toThrow('Incomplete Termflix frame 2');
});
