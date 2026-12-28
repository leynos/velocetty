/**
 * @file Check the Linux RSS reader seam and its failure evidence.
 * These examples exercise resource parsing and read errors without opening
 * process status files or launching Electron.
 */
import {expect, test} from 'bun:test';
import {readRss} from '../replay/four-pane/resources';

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
