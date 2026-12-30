/** @file Verify bell reads independently of Electron and the real filesystem. */
import {expect, test} from 'bun:test';
import {readWindowBell} from '../../app/window-bell';

test('only a configured bell reaches the reader and failures redact paths', async () => {
  const reads: string[] = [];
  const warnings: string[][] = [];
  const warn = (channel: string, category: string) => warnings.push([channel, category]);
  const read = async (path: string) => {
    reads.push(path);
    if (path === 'private') throw Object.assign(new Error(path), {code: 'EACCES'});
    if (path === 'unclassified') throw new Error('private path');
    return Uint8Array.of(1, 2);
  };
  expect(await readWindowBell(undefined, read, warn)).toBeNull();
  expect(await readWindowBell('bell', read, warn)).toBe('AQI=');
  expect(await readWindowBell('private', read, warn)).toBeNull();
  expect(await readWindowBell('unclassified', read, warn)).toBeNull();
  expect(reads).toEqual(['bell', 'private', 'unclassified']);
  expect(warnings).toEqual([
    ['window:bell', 'EACCES'],
    ['window:bell', 'unavailable']
  ]);
});

test('the packaged window channels match the preload source', async () => {
  const expected = await Bun.file('shared/src/ipc/window-channels.ts').text();
  expect(await Bun.file('app/ipc/window-channels.ts').text()).toBe(expected);
});
