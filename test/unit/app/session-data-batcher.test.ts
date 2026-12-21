/** @file UTF-8 preservation and timer cancellation for PTY batches. */
import {describe, expect, test} from 'bun:test';

import DataBatcher from '../../../app/session-data-batcher';

describe('DataBatcher', () => {
  test('preserves a UTF-8 character split across an explicit restore flush', () => {
    const batches: string[] = [];
    const batcher = new DataBatcher('session-uid', (data) => batches.push(data));
    const encoded = Buffer.from('A🧭Z');

    batcher.write(encoded.subarray(0, 3));
    batcher.flush();
    expect(batches).toEqual(['session-uidA']);

    batcher.write(encoded.subarray(3));
    batcher.flush();
    expect(batches).toEqual(['session-uidA', 'session-uid🧭Z']);
  });

  test('empty flush emits nothing and cancels the pending timer', async () => {
    const batches: string[] = [];
    const batcher = new DataBatcher('session-uid', (data) => batches.push(data));
    batcher.write(Buffer.from([240]));
    batcher.flush();

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(batches).toEqual([]);
  });
});
