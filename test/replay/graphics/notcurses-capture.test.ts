/** @file Guard the inspectable Notcurses screen capture format. */
import {expect, test} from 'bun:test';
import {
  appendDistinctFrame,
  notcursesSampleIntervalMs,
  validateCapture,
  type NotcursesCaptureFrame
} from './notcurses-capture';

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
