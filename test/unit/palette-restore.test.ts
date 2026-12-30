/**
 * @file Verify palette-restore classification and polling independently of evidence storage.
 * A reader alone can compare pixels and cells without creating screenshots or sidecar files on disk.
 */
import {expect, test} from 'bun:test';
import {readPalette, decodePalette, captureAndJournalPalette} from '../replay/palette';
import {compareRestore, classifyRestore, pollPaletteRestore} from '../replay/palette-restore';
import {referenceFrame, sampleRow} from './palette-fixtures';

test('restore classification separates cell identity, missing controls and changed pixels', () => {
  const expected = referenceFrame();
  const reading = {...expected, id: 'sample', cellWidth: 1, captureCompletedAtMs: 150, hash: 'hash'};
  const blank = {...reading, pixels: null, reason: 'control-clipped' as const};
  expect(compareRestore(expected, reading)).toBe('current');
  expect(compareRestore(expected, {...reading, pixels: [[1, 2, 3]]})).toBe('changed-pixels');
  expect(compareRestore(expected, blank)).toBe('missing-control');
  expect(compareRestore(expected, {...blank, cells: []})).toBe('changed-cells');
  expect(classifyRestore(expected, reading, 100)).toEqual({
    ...reading,
    captureCompletedAtMs: 50,
    comparison: 'current'
  });
  expect(reading.captureCompletedAtMs).toBe(150);
});

test('a read-only poll classifies two captures without invoking the journal command', async () => {
  const expected = referenceFrame();
  const events: string[] = [];
  const picture = Buffer.from('image');
  const reader = {
    cells: async () => {
      events.push('cells');
      return {cells: expected.cells, cellWidth: 1};
    },
    screenshot: async () => {
      events.push('screenshot');
      return picture;
    },
    decode: async () => {
      events.push('decode');
      return {width: 5, height: 1, bitmap: sampleRow(expected.pixels).toString('base64')};
    },
    now: () => 125
  };
  const outcome = await pollPaletteRestore(async () => {
    const capture = await readPalette(reader, 'query');
    return classifyRestore(expected, await decodePalette(reader, capture), 100);
  });
  expect(outcome).toMatchObject({finalFrameObserved: true, frame: {comparison: 'current', captureCompletedAtMs: 25}});
  expect(events).toEqual(['cells', 'screenshot', 'decode', 'cells', 'screenshot', 'decode']);
  events.length = 0;
  const recorded = await captureAndJournalPalette(reader, 'query', async () => {
    events.push('journal');
  });
  expect(classifyRestore(expected, recorded.reading, 100)).toEqual(outcome.frame);
  expect(events).toEqual(['cells', 'screenshot', 'journal', 'decode']);
});
