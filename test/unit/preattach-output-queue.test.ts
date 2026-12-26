/** @file Tests FIFO startup-write ordering before and after terminal attachment. */
import {expect, test} from 'bun:test';
import {PreAttachOutputQueue, type PendingTerminalWrite} from '../../lib/utils/preattach-output-queue';

const write = (data: string, bytes: number | null): PendingTerminalWrite => ({data, bytes, done: () => {}});

test('drains startup writes in FIFO order before a later write', () => {
  const queue = new PreAttachOutputQueue();
  const firstStartup = write('startup one', 11);
  const secondStartup = write('startup two', 11);
  const later = write('after attach', 23);

  queue.enqueue(firstStartup);
  queue.enqueue(secondStartup);
  const submittedBeforeAttach = queue.drain();
  queue.enqueue(later);

  expect([...submittedBeforeAttach, ...queue.drain()]).toEqual([firstStartup, secondStartup, later]);
  expect(queue.drain()).toEqual([]);
});

test('clear discards queued writes on close', () => {
  const queue = new PreAttachOutputQueue();
  queue.enqueue(write('pending', 7));
  queue.clear();
  expect(queue.drain()).toEqual([]);
});
