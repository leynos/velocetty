/**
 * @file Check the Linux RSS reader seam and its failure evidence.
 * These examples exercise resource parsing and read errors without opening
 * process status files or launching Electron.
 */
import {expect, test} from 'bun:test';
import {readRendererHeap, readRss, resources} from '../replay/four-pane/resources';
import type {ElectronApplication, Page} from 'playwright';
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

test('resource snapshots align processes, RSS errors and payload bytes without exposing session IDs', async () => {
  const metrics = [
    {pid: 101, type: 'Browser', memory: {workingSetSize: 19}},
    {pid: 202, type: 'Tab', memory: {workingSetSize: 20}}
  ];
  const sessions = new Map<string, unknown>([
    ['one', {batcher: {uid: 'ü', dataBytes: 15}}],
    ['two', {}]
  ]);
  const main = {
    app: {getAppMetrics: () => metrics},
    BrowserWindow: {getAllWindows: () => [{sessions}]}
  };
  const app = z
    .custom<ElectronApplication>(() => true)
    .parse({
      evaluate: async <Result>(read: (source: typeof main) => Result) => read(main)
    });
  const page = z
    .custom<Page>(() => true)
    .parse({
      context: () => ({
        newCDPSession: async () => ({send: async () => ({usedSize: 937}), detach: async () => {}})
      })
    });
  const snapshot = await resources(app, page, async (file) => {
    if (file === '/proc/101/status') return 'VmRSS: 477 kB';
    throw new Error('Process exited');
  });
  expect(snapshot).toEqual({
    processes: [
      {pid: 101, type: 'Browser'},
      {pid: 202, type: 'Tab'}
    ],
    workingSetKiB: [19, 20],
    residentKiB: [477, null],
    rssErrors: [{pid: 202, error: 'Process exited'}],
    mainHeap: expect.any(Number),
    batchBytes: [13, null],
    rendererHeap: 937
  });
});
