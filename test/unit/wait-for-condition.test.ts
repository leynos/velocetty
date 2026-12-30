/** @file Keep asynchronous observations inside the supplied replay deadline. */
import {expect, test} from 'bun:test';
import {waitForCondition} from '../testUtils/wait-for-condition';

test('the polling deadline rejects late success', async () => {
  await expect(
    waitForCondition(
      async () => {
        await Bun.sleep(25);
        return true;
      },
      5,
      'late success'
    )
  ).rejects.toThrow('late success');
});

test('a stalled observation cannot prevent timeout', async () => {
  const pending = Promise.withResolvers<boolean>();
  try {
    await expect(waitForCondition(() => pending.promise, 5, 'blocked observation')).rejects.toThrow(
      'blocked observation'
    );
  } finally {
    pending.resolve(true);
  }
});

test('early success ends polling while a rejected observation retains its error', async () => {
  await waitForCondition(async () => true, 1000, 'unexpected timeout');
  const cause = new Error('observation failed');
  await expect(
    waitForCondition(
      async () => {
        throw cause;
      },
      1000,
      'unexpected timeout'
    )
  ).rejects.toBe(cause);
});

test('polling continues after a false observation until the first success', async () => {
  let reads = 0;
  await waitForCondition(
    async () => {
      reads++;
      return reads === 2;
    },
    1000,
    'second observation missing'
  );
  expect(reads).toBe(2);
});
