/** @file Tests controlled scheduling and cumulative parser acknowledgements. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {OutputParserProgress} from '../../lib/utils/output-parser-progress';

function controlledScheduler() {
  const callbacks: Array<() => void> = [];
  const schedule = (callback: () => void): void => {
    callbacks.push(callback);
  };
  return {callbacks, schedule};
}

test('coalesces acknowledgements from a parser slice independently per session', () => {
  const schedulerA = controlledScheduler();
  const schedulerB = controlledScheduler();
  const sessionA = new OutputParserProgress(schedulerA.schedule);
  const sessionB = new OutputParserProgress(schedulerB.schedule);
  const acknowledgementsA: number[] = [];
  const acknowledgementsB: number[] = [];

  sessionA.recordReceivedBytes(7);
  sessionB.recordReceivedBytes(5);
  sessionA.complete(3, (bytes) => acknowledgementsA.push(bytes));
  sessionA.complete(7, (bytes) => acknowledgementsA.push(bytes));
  sessionB.complete(5, (bytes) => acknowledgementsB.push(bytes));

  expect(schedulerA.callbacks).toHaveLength(1);
  expect(schedulerB.callbacks).toHaveLength(1);
  expect(acknowledgementsA).toEqual([]);
  expect(acknowledgementsB).toEqual([]);
  schedulerA.callbacks.shift()?.();
  schedulerB.callbacks.shift()?.();
  expect(acknowledgementsA).toEqual([7]);
  expect(acknowledgementsB).toEqual([5]);
});

test('does not acknowledge after close and ignores synthetic output offsets', () => {
  const scheduler = controlledScheduler();
  const progress = new OutputParserProgress(scheduler.schedule);
  const acknowledgements: number[] = [];
  progress.recordReceivedBytes(8);
  progress.complete(8, (bytes) => acknowledgements.push(bytes));
  progress.complete(null, (bytes) => acknowledgements.push(bytes));
  progress.close();

  expect(scheduler.callbacks).toHaveLength(1);
  scheduler.callbacks.shift()?.();
  expect(acknowledgements).toEqual([]);
});

test('reports invalid and closed receipts without advancing parser state', () => {
  const progress = new OutputParserProgress(() => {});
  expect(progress.recordReceivedBytes(5)).toEqual({kind: 'accepted', total: 5});
  for (const bytes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(progress.recordReceivedBytes(bytes)).toEqual({kind: 'refused', reason: 'invalid', total: 5});
  }
  expect(progress.received).toBe(5);
  expect(progress.recordReceivedBytes(1)).toEqual({kind: 'accepted', total: 6});

  progress.close();
  expect(progress.recordReceivedBytes(1)).toEqual({kind: 'refused', reason: 'closed', total: 6});
  expect(progress.received).toBe(6);
});

test('refuses exhaustion once and preserves the final valid parser counter', () => {
  const progress = new OutputParserProgress(() => {}, {
    receivedBytes: Number.MAX_SAFE_INTEGER,
    completedBytes: Number.MAX_SAFE_INTEGER
  });
  expect(progress.recordReceivedBytes(0)).toEqual({kind: 'accepted', total: Number.MAX_SAFE_INTEGER});
  expect(progress.recordReceivedBytes(1)).toEqual({
    kind: 'refused',
    reason: 'exhausted',
    total: Number.MAX_SAFE_INTEGER
  });
  const closed = progress.recordReceivedBytes(1);
  expect(closed).toEqual({kind: 'refused', reason: 'closed', total: Number.MAX_SAFE_INTEGER});
  expect(progress.received).toBe(Number.MAX_SAFE_INTEGER);
});

function feedSlice(progress: OutputParserProgress, lengths: number[], offset: number, actual: number[]) {
  for (const length of lengths) {
    offset += length;
    progress.complete(length === 0 ? null : offset, (bytes) => actual.push(bytes));
  }
  return offset;
}

test('each parser slice acknowledges its last source offset unless closed', () => {
  const slice = fc.record({
    lengths: fc.array(fc.integer({min: 0, max: 4096}), {maxLength: 10}),
    close: fc.boolean()
  });
  fc.assert(
    fc.property(fc.array(slice, {maxLength: 20}), (slices) => {
      const {schedule, callbacks} = controlledScheduler();
      const progress = new OutputParserProgress(schedule);
      const actual: number[] = [];
      const expected: number[] = [];
      let closed = false;
      let offset = 0;
      for (const {lengths, close} of slices) {
        const before = offset;
        if (!closed) progress.recordReceivedBytes(lengths.reduce((total, length) => total + length, 0));
        offset = feedSlice(progress, lengths, offset, actual);
        const scheduled = !closed && before !== offset;
        expect(callbacks).toHaveLength(Number(scheduled));
        if (close) {
          progress.close();
          closed = true;
        } else if (scheduled) {
          expected.push(offset);
        }
        callbacks.shift()?.();
        expect(actual).toEqual(expected);
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
}, 30_000);
