/** @file UTF-8 preservation and scheduled flush cancellation for PTY batches. */
import {describe, expect, test} from 'bun:test';

import DataBatcher from '../../../app/session-data-batcher';
import type {FlushScheduler} from '../../../app/session-data-batcher';

type ScheduledFlush = {callback: () => void; cancelled: boolean};

const createFlushScheduler = () => {
  const scheduled: ScheduledFlush[] = [];
  const schedule: FlushScheduler = (callback) => {
    const flush = {callback, cancelled: false};
    scheduled.push(flush);
    return () => {
      flush.cancelled = true;
    };
  };
  return {schedule, scheduled};
};

describe('DataBatcher', () => {
  test('preserves a UTF-8 character split across an explicit restore flush', () => {
    const batches: string[] = [];
    const {schedule} = createFlushScheduler();
    const batcher = new DataBatcher('session-uid', (data) => batches.push(data), schedule);
    const encoded = Buffer.from('A🧭Z');

    batcher.write(encoded.subarray(0, 3));
    batcher.flush();
    expect(batches).toEqual(['session-uidA']);

    batcher.write(encoded.subarray(3));
    batcher.flush();
    expect(batches).toEqual(['session-uidA', 'session-uid🧭Z']);
  });

  test('empty flush cancels the pending callback and emits nothing', () => {
    const batches: string[] = [];
    const {schedule, scheduled} = createFlushScheduler();
    const batcher = new DataBatcher('session-uid', (data) => batches.push(data), schedule);
    batcher.write(Buffer.from([240]));
    batcher.flush();

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.cancelled).toBe(true);
    scheduled[0]?.callback();
    expect(batches).toEqual([]);
  });
});
