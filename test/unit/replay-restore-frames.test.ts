/** @file Verify bounded restore queries without a browser or an evidence writer. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {sampleRestoreFrames} from '../replay/presentation';
import {digest} from '../replay/digest';

test('restore samples are lazy and do not start the next capture until consumed', async () => {
  const calls: string[] = [];
  const image = Buffer.from('sample');
  const reader = {
    paint: async () => {
      calls.push('paint');
    },
    picture: async () => {
      calls.push('picture');
      return image;
    }
  };
  // SAFETY: Both injected readers ignore the opaque page.
  const frames = sampleRestoreFrames({} as Page, 10, () => 10 + calls.length, reader);
  expect(calls).toEqual([]);
  let count = 0;
  for await (const frame of frames) {
    count++;
    expect(calls.slice(-2)).toEqual(['paint', 'picture']);
    expect(calls).toHaveLength(count * 2);
    expect(frame).toEqual({image, hash: digest(image), elapsed: count * 2});
  }
  expect(count).toBe(8);
});
