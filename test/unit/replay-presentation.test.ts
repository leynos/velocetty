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
  const writer = Promise.withResolvers<typeof schedule>();
  const sampled = Promise.withResolvers<void>();
  let clock = 10;
  const delivery = sampleDelivery(
    page,
    writer.promise,
    () => {
      clock += 7;
      return clock;
    },
    {
      picture: async (target) => {
        expect(target).toBe(page);
        events.push('picture');
        return image;
      },
      countWrites: async (target) => {
        expect(target).toBe(page);
        events.push('writes');
        sampled.resolve();
        return 3;
      }
    }
  );
  await sampled.promise;
  expect(events.slice(0, 2)).toEqual(['picture', 'writes']);
  writer.resolve(schedule);
  const result = await delivery;
  expect(result.schedule).toBe(schedule);
  expect(events).toEqual(['picture', 'writes', 'picture', 'writes']);
  const frame = {hash: digest(image), writeCount: 3, elapsed: 7};
  expect(result.filmstrip).toEqual([frame, {...frame, elapsed: 14}]);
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
