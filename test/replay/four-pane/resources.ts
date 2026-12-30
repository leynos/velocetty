/** @file Sample Linux process RSS, PTY batching and renderer heap without retaining session identifiers. */
import {readFile} from 'node:fs/promises';
import type {ElectronApplication, Page} from 'playwright';

type Session = {batcher?: {dataBytes: number; uid: string}};
type StatusReader = (file: string) => Promise<string>;
export type RssReading = Readonly<{pid: number; residentKiB: number | null; error?: string}>;

const readStatusFile: StatusReader = (file) => readFile(file, 'utf8');

/** Example: rssKiB('VmRSS: 123 kB') returns 123. A missing Linux counter remains absent. */
export function rssKiB(status: string) {
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
  return match ? Number(match[1]) : null;
}
export async function readRss(pid: number, readStatus: StatusReader = readStatusFile): Promise<RssReading> {
  try {
    return {pid, residentKiB: rssKiB(await readStatus(`/proc/${pid}/status`))};
  } catch (error) {
    return {
      pid,
      residentKiB: null,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function rendererHeap(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    const usage = await session.send('Runtime.getHeapUsage');
    return usage.usedSize;
  } finally {
    await session.detach();
  }
}

/** Example: a failed CDP heap query retains a null reading and the error. */
export async function readRendererHeap(page: Page) {
  try {
    return {usedBytes: await rendererHeap(page), error: null};
  } catch (error) {
    return {usedBytes: null, error: error instanceof Error ? error.message : String(error)};
  }
}

/** Example: resources(app,page) distinguishes main-process PTY batches from pending xterm callbacks. */
export async function resources(app: ElectronApplication, page: Page, readStatus: StatusReader = readStatusFile) {
  const data = await app.evaluate(({app: main, BrowserWindow}) => {
    const metrics = main.getAppMetrics();
    const sessions: Map<string, Session> = BrowserWindow.getAllWindows()[0].sessions;
    const batchBytes = Array.from(sessions.values(), ({batcher}) =>
      batcher ? batcher.dataBytes - Buffer.byteLength(batcher.uid) : null
    );
    return {
      processes: metrics.map(({pid, type}) => ({pid, type})),
      workingSetKiB: metrics.map((item) => item.memory.workingSetSize),
      mainHeap: process.memoryUsage().heapUsed,
      batchBytes
    };
  });
  const rss = await Promise.all(data.processes.map(({pid}) => readRss(pid, readStatus)));
  const rssErrors = rss.flatMap(({pid, error}) => (error ? [{pid, error}] : []));
  const heap = await readRendererHeap(page);
  const reading = {
    ...data,
    residentKiB: rss.map(({residentKiB}) => residentKiB),
    rssErrors,
    rendererHeap: heap.usedBytes
  };
  return heap.error === null ? reading : {...reading, rendererHeapError: heap.error};
}
