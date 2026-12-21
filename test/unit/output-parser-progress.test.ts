/** @file Tests controlled scheduling and cumulative parser acknowledgements. */
import {expect, test} from 'bun:test';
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
  progress.complete(8, (bytes) => acknowledgements.push(bytes));
  progress.complete(null, (bytes) => acknowledgements.push(bytes));
  progress.close();

  expect(scheduler.callbacks).toHaveLength(1);
  scheduler.callbacks.shift()?.();
  expect(acknowledgements).toEqual([]);
});
