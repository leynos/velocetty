/**
 * @file Verify presentation timing through injected read and paint ports.
 * The cases exercise `presentation.ts` to ensure delivery sampling and
 * checkpoint capture use their declared browser boundaries.
 */
import {expect, test} from 'bun:test';
import {z} from 'zod';
import type {Page} from 'playwright';
import {digest} from '../replay/digest';
import {paintAndCaptureUntilCurrent, sampleDelivery} from '../replay/presentation';

const page = z.custom<Page>(() => true).parse({});

test('delivery sampling uses injected picture and write-count reads', async () => {
  const events: string[] = [];
  const image = Buffer.from('frame');
  const schedule = {requested: [], emitted: []};
  const result = await sampleDelivery(page, Promise.resolve(schedule), () => 10, {
    picture: async (target) => {
      expect(target).toBe(page);
      events.push('picture');
      return image;
    },
    countWrites: async (target) => {
      expect(target).toBe(page);
      events.push('writes');
      return 3;
    }
  });

  expect(events).toEqual(['picture', 'writes', 'picture', 'writes']);
  expect(result).toEqual({
    schedule,
    filmstrip: Array.from({length: 2}, () => ({hash: digest(image), writeCount: 3, elapsed: 0}))
  });
});

test('checkpoint capture uses injected paint and picture reads until a current frame', async () => {
  const events: string[] = [];
  const first = Buffer.from('stale');
  const current = Buffer.from('current');
  let index = 0;
  const result = await paintAndCaptureUntilCurrent(page, [digest(current)], {
    paint: async (target) => {
      expect(target).toBe(page);
      events.push('paint');
    },
    picture: async (target) => {
      expect(target).toBe(page);
      events.push('picture');
      index += 1;
      return index === 1 ? first : current;
    }
  });

  expect(events).toEqual(['paint', 'picture', 'paint', 'picture']);
  expect(result).toEqual({first, latest: current, delayed: true, attempts: 2, picture: digest(current)});
});
