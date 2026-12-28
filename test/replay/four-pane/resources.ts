/** @file Sample Linux process RSS, PTY batching and renderer heap without retaining session identifiers. */
import {readFile} from 'node:fs/promises';
import type {ElectronApplication, Page} from 'playwright';

type Session = {batcher?: {dataBytes: number; uid: string}};

/** Example: rssKiB('VmRSS: 123 kB') returns 123. A missing Linux counter remains absent. */
export function rssKiB(status: string) {
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
  return match ? Number(match[1]) : null;
}
async function processRss(pid: number) {
  const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => null);
  return status === null ? null : rssKiB(status);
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

/** Example: resources(app,page) distinguishes main-process PTY batches from pending xterm callbacks. */
export async function resources(app: ElectronApplication, page: Page) {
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
  const residentKiB = await Promise.all(data.processes.map(({pid}) => processRss(pid)));
  return {...data, residentKiB, rendererHeap: await rendererHeap(page)};
}
