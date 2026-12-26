/** @file Pin the offline input independently of the live terminal check. */
import {createHash} from 'node:crypto';
import {expect, test} from 'bun:test';
import {recap} from '../replay/recap/frames';

test('synthetic recap brackets, resize and expected narrow caption', () => {
  const frames = recap();
  const bytes = frames.map((frame) => frame.start + frame.end).join('');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    '5abbda989d55b4f34d53f0b055cbf651d27da50b1683db0b5a71c57ef0205aa8'
  );
  expect(frames[8].lines).toEqual(['▘▝▗▖▘▝▗▖▘▝', '08 12 revi', 'ews', '08']);
  expect(frames[23].lines.slice(1)).toEqual(['23 03 releases', '', '23']);
  expect(bytes.split('\x1B[?2026h')).toHaveLength(25);
  expect(bytes.split('\x1B[?7h\x1B[?2026l')).toHaveLength(25);
});
