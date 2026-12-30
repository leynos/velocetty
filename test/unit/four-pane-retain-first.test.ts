/** @file Check that concurrent evidence submissions share one write and can retry after failure. */
import {expect, test} from 'bun:test';
import {retainFirst} from '../replay/four-pane/retain-first';

test('concurrent callers wait for the first write and later evidence cannot replace it', async () => {
  const gate = Promise.withResolvers<void>();
  const events: string[] = [];
  const retain = retainFirst(async (value: string) => {
    events.push(value);
    await gate.promise;
  });
  const first = retain('first');
  const waiting = retain('second').then(() => events.push('settled'));
  await Promise.resolve();
  expect(events).toEqual(['first']);
  gate.resolve();
  await Promise.all([first, waiting]);
  await retain('later');
  expect(events).toEqual(['first', 'settled']);
});

test('concurrent failures share the error and the next submission retries once', async () => {
  const writes: string[] = [];
  const failure = new Error('write failed');
  const retain = retainFirst(async (value: string) => {
    writes.push(value);
    if (writes.length === 1) throw failure;
  });
  const results = await Promise.allSettled([retain('first'), retain('waiting')]);
  for (const result of results) expect(result).toEqual({status: 'rejected', reason: failure});
  await retain('retry');
  await retain('later');
  expect(writes).toEqual(['first', 'retry']);
});
