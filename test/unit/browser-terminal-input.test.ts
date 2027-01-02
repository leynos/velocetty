/** @file Browser paste framing and backpressure across input windows. */
import {expect, test} from 'bun:test';
import {inputWindow} from '../browser-terminal/service/input';
import {ptyInput} from '../browser-terminal/service/pty-input';
import {initialCredit, maxPayload} from '../browser-terminal/service/protocol';

test('a stalled PTY holds one further input window and resumes in order', () => {
  const frames: Uint8Array[] = [];
  const writer = inputWindow((bytes) => frames.push(bytes));
  const first = new Uint8Array(initialCredit).fill(1);
  const second = new Uint8Array(initialCredit).map((_, i) => i % 251);
  writer.enqueue(first);
  writer.enqueue(second);
  expect(frames.length).toBe(initialCredit / maxPayload);
  expect(() => writer.enqueue(Uint8Array.of(3))).toThrow('Input backlog full');
  writer.acknowledge(5);
  expect(frames.at(-1)).toEqual(second.slice(0, 5));
  writer.acknowledge(initialCredit - 5);
  expect(frames.every((frame) => frame.length <= maxPayload)).toBe(true);
  expect(Buffer.concat(frames)).toEqual(Buffer.concat([first, second]));
});

test('input credit can only replenish outstanding bytes', () => {
  const writer = inputWindow(() => {});
  writer.enqueue(Uint8Array.of(1));
  for (const count of [-1, 0, 0.5, 2, Number.NaN]) {
    expect(() => writer.acknowledge(count)).toThrow('Invalid input credit');
  }
  writer.acknowledge(1);
  expect(() => writer.acknowledge(1)).toThrow('Invalid input credit');
});

if (process.platform === 'linux') {
  test('PTY input acknowledges only bytes accepted by the master fd', async () => {
    const drained = Promise.withResolvers<void>();
    const writes: Array<{fd: number; bytes: number[]}> = [];
    const credits: number[] = [];
    let stops = 0;
    const writer = ptyInput(
      {fd: 19},
      (count) => {
        credits.push(count);
        if (credits.length === 2) drained.resolve();
      },
      () => {
        stops += 1;
      },
      (fd, pending) => {
        writes.push({fd, bytes: [...pending]});
        return Math.min(2, pending.length);
      }
    );

    try {
      writer.enqueue(Uint8Array.of(65, 66, 67));
      expect(writes).toEqual([{fd: 19, bytes: [65, 66, 67]}]);
      expect(credits).toEqual([2]);
      await drained.promise;
      expect(writes).toEqual([
        {fd: 19, bytes: [65, 66, 67]},
        {fd: 19, bytes: [67]}
      ]);
      expect(credits).toEqual([2, 1]);
      expect(stops).toBe(0);
    } finally {
      writer.close();
    }
  });

  test('PTY input holds credit on EAGAIN and rejects an overfull backlog', () => {
    const credits: number[] = [];
    let writes = 0;
    let stops = 0;
    const writer = ptyInput(
      {fd: 23},
      (count) => credits.push(count),
      () => {
        stops += 1;
      },
      () => {
        writes += 1;
        throw Object.assign(new Error('would block'), {code: 'EAGAIN'});
      }
    );

    writer.enqueue(new Uint8Array(initialCredit));

    expect(writes).toBe(1);
    expect(credits).toEqual([]);
    expect(stops).toBe(0);
    expect(() => writer.enqueue(Uint8Array.of(1))).toThrow('Input credit exhausted');
    writer.close();
  });

  test('PTY input retries the same bytes after EAGAIN and acknowledges them once', async () => {
    const drained = Promise.withResolvers<void>();
    const credits: number[] = [];
    const attempts: number[][] = [];
    const writer = ptyInput(
      {fd: 23},
      (count) => {
        credits.push(count);
        drained.resolve();
      },
      () => drained.reject(new Error('Unexpected session stop')),
      (_fd, pending) => {
        attempts.push([...pending]);
        if (attempts.length === 1) throw Object.assign(new Error('would block'), {code: 'EAGAIN'});
        return pending.length;
      }
    );
    try {
      writer.enqueue(Uint8Array.of(65, 66));
      expect(attempts).toEqual([[65, 66]]);
      expect(credits).toEqual([]);
      await drained.promise;
      expect(attempts).toEqual([
        [65, 66],
        [65, 66]
      ]);
      expect(credits).toEqual([2]);
    } finally {
      writer.close();
    }
  });

  test('PTY input stops the session after a fatal master write error', () => {
    const credits: number[] = [];
    let stops = 0;
    const writer = ptyInput(
      {fd: 29},
      (count) => credits.push(count),
      () => {
        stops += 1;
      },
      () => {
        throw new Error('write failed');
      }
    );

    writer.enqueue(Uint8Array.of(65));

    expect(credits).toEqual([]);
    expect(stops).toBe(1);
    writer.close();
  });
}

test('one paste can span immediate and pending credit without partial rejection', () => {
  const frames: Uint8Array[] = [];
  const writer = inputWindow((frame) => frames.push(frame));
  expect(() => writer.enqueue(new Uint8Array(2 * initialCredit + 1))).toThrow('Input backlog full');
  expect(frames).toHaveLength(0);
  const paste = new Uint8Array(initialCredit + 1).fill(8);
  writer.enqueue(paste);
  expect(Buffer.concat(frames).length).toBe(initialCredit);
  writer.acknowledge(1);
  expect(Buffer.concat(frames)).toEqual(Buffer.from(paste));
});
