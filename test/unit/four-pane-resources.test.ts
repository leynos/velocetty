/**
 * @file Check the Linux RSS reader seam and its failure evidence.
 * These examples exercise resource parsing and read errors without opening
 * process status files or launching Electron.
 */
import {expect, test} from 'bun:test';
import {readRendererHeap, readRss} from '../replay/four-pane/resources';
import type {Page} from 'playwright';
import {z} from 'zod';

test('RSS reads return the process id and parsed resident memory', async () => {
  const reading = await readRss(321, async (file) => {
    expect(file).toBe('/proc/321/status');
    return 'Name: test\nVmRSS: 123 kB\n';
  });

  expect(reading).toEqual({pid: 321, residentKiB: 123});
});

test('RSS read failures retain their reason alongside the absent value', async () => {
  const reading = await readRss(321, async () => {
    throw new Error('permission denied');
  });

  expect(reading).toEqual({pid: 321, residentKiB: null, error: 'permission denied'});
});

test('renderer heap errors retain an absent reading and detach the CDP session', async () => {
  let detached = false;
  const page = z
    .custom<Page>(() => true)
    .parse({
      context: () => ({
        newCDPSession: async () => ({
          send: async () => {
            throw new Error('CDP unavailable');
          },
          detach: async () => {
            detached = true;
          }
        })
      })
    });
  expect(await readRendererHeap(page)).toEqual({usedBytes: null, error: 'CDP unavailable'});
  expect(detached).toBe(true);
});

test('renderer heap success reports the CDP byte count and detaches', async () => {
  let detached = false;
  const page = z
    .custom<Page>(() => true)
    .parse({
      context: () => ({
        newCDPSession: async () => ({
          send: async () => ({usedSize: 4096}),
          detach: async () => {
            detached = true;
          }
        })
      })
    });
  expect(await readRendererHeap(page)).toEqual({usedBytes: 4096, error: null});
  expect(detached).toBe(true);
});
