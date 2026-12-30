/**
 * @file Check the kmug recording and synthetic screens with notcurses-capture.
 * Use notcurses-summary to verify the four demos in the final captured screen.
 */
import {expect, test} from 'bun:test';
import {
  appendDistinctFrame,
  captureSequence,
  notcursesSampleIntervalMs,
  validateCapture,
  type NotcursesCaptureFrame
} from '../../replay/graphics/notcurses-capture';
import recording from '../../replay/graphics/fixtures/notcurses-kmug.json';
import {demoFrames} from '../../replay/graphics/notcurses-summary';

const frame = (text: string, elapsedMs: number): NotcursesCaptureFrame => ({
  elapsedMs,
  rows: [text, ...Array.from({length: 44}, () => '')]
});

test('Notcurses capture keeps changing screen states and the completion marker', () => {
  const frames: NotcursesCaptureFrame[] = [];
  expect(appendDistinctFrame(frames, frame('keller', 0))).toBe(true);
  expect(appendDistinctFrame(frames, frame('keller', 500))).toBe(false);
  expect(appendDistinctFrame(frames, frame('mojibake', 1000))).toBe(true);
  expect(appendDistinctFrame(frames, frame('BAUD-KMUG-DONE', 1500))).toBe(true);
  expect(frames.map(({rows}) => rows[0])).toEqual(['keller', 'mojibake', 'BAUD-KMUG-DONE']);
  expect(() => validateCapture({selection: 'kmug', sampleIntervalMs: notcursesSampleIntervalMs, frames})).not.toThrow();
});

test('Notcurses capture rejects incomplete or malformed geometry', () => {
  const base = {selection: 'kmug' as const, sampleIntervalMs: notcursesSampleIntervalMs};
  expect(() => validateCapture({...base, frames: [frame('same', 0)]})).toThrow('enough screen changes');
  const broken = frame('bad geometry', 500);
  broken.rows.pop();
  expect(() => validateCapture({...base, frames: [frame('keller', 0), frame('mojibake', 500), broken]})).toThrow(
    '45 text rows'
  );
});

test('the packaged kmug recording completed all four demos', () => {
  if (recording.selection !== 'kmug') throw new Error('Wrong demo selection');
  validateCapture({...recording, selection: recording.selection});
  const summary = recording.frames.at(-1)?.rows ?? [];
  expect(demoFrames(summary).map(({frames}) => frames)).toEqual([140, 890, 210, 768]);
});

const valid = {
  selection: 'kmug' as const,
  sampleIntervalMs: notcursesSampleIntervalMs,
  frames: [frame('keller', 0), frame('grid', 500), frame('BAUD-KMUG-DONE', 1000)]
};

test('a different sampling interval invalidates a capture', () => {
  expect(() => validateCapture({...valid, sampleIntervalMs: 250})).toThrow('Unexpected Notcurses capture settings');
});

test('a marker on an earlier screen does not prove completion', () => {
  expect(() => validateCapture({...valid, frames: [...valid.frames, frame('grid', 1500)]})).toThrow(
    'completion marker'
  );
});

for (const elapsedMs of [499, Number.NaN, Number.POSITIVE_INFINITY]) {
  test(`a final timestamp of ${elapsedMs} after 500 ms is invalid`, () => {
    const frames = [...valid.frames.slice(0, 2), frame('BAUD-KMUG-DONE', elapsedMs)];
    expect(() => validateCapture({...valid, frames})).toThrow('must be ordered');
  });
}

test.each([
  'FAILED',
  'ABORTED',
  'SKIPPED'
])('a positive frame count cannot excuse the Notcurses status %s', (marker) => {
  const summary = recording.frames.at(-1)?.rows ?? [];
  const flagged = summary.map((line) => (line.includes('keller') ? `${line}│${marker}` : line));
  expect(() => demoFrames(flagged)).toThrow('Incomplete Notcurses demo: keller');
});

test.each(['unknown', '9007199254740992', '1.5'])('reject an invalid Notcurses frame count of %s', (count) => {
  const summary = recording.frames.at(-1)?.rows ?? [];
  const invalid = summary.map((line) => {
    if (!line.includes('keller')) return line;
    const fields = line.split('│');
    fields[3] = count;
    return fields.join('│');
  });
  expect(() => demoFrames(invalid)).toThrow('Incomplete Notcurses demo: keller');
});

function samplingClock(screens: string[]) {
  let clock = 12_345;
  const waits: number[] = [];
  const ports = {
    now: () => clock,
    sleep: async (ms: number) => {
      waits.push(ms);
      clock += ms;
    },
    readRows: async () => {
      const text = screens.shift();
      if (text === undefined) throw new Error('Read past the last expected screen');
      return frame(text, 0).rows;
    }
  };
  return {ports, waits};
}

test('sampling stops on the completion screen without sleeping again', async () => {
  const {ports, waits} = samplingClock(['keller', 'keller', 'grid', 'BAUD-KMUG-DONE']);
  const capture = await captureSequence({...ports, timeoutMs: 5000});
  expect(capture.frames).toEqual([frame('keller', 0), frame('grid', 1000), frame('BAUD-KMUG-DONE', 1500)]);
  expect(waits).toEqual([500, 500, 500]);
  validateCapture(capture);
});

test('sampling includes the exact timeout boundary and leaves an incomplete capture for validation', async () => {
  const {ports, waits} = samplingClock(['keller', 'grid', 'still running']);
  const capture = await captureSequence({...ports, timeoutMs: 1000});
  expect(capture.frames).toEqual([frame('keller', 0), frame('grid', 500), frame('still running', 1000)]);
  expect(waits).toEqual([500, 500, 500]);
  expect(() => validateCapture(capture)).toThrow('completion marker');
});
