/** @file Verify bounded restore queries without a browser or an evidence writer. */
import {expect, test} from 'bun:test';
import type {Page} from 'playwright';
import {sampleRestoreFrame} from '../replay/presentation';
import {digest} from '../replay/digest';

test('a restore sample reads one frame without requesting a paint', async () => {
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
  const frame = await sampleRestoreFrame({} as Page, 10, () => 10 + calls.length, reader);
  expect(calls).toEqual(['picture']);
  expect(frame).toEqual({image, hash: digest(image), elapsed: 1});
});
