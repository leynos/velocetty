/** @file Exercise the actual sample scheduler, transition failure writer and final drain. */
import {expect, test} from 'bun:test';
import {collectIntervals, scheduledTransition} from '../replay/four-pane/schedule';

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (delay: number) => {
      now += delay;
    }
  };
}

const interval = (bytesSubmitted: number) => Array.from({length: 4}, () => ({bytesSubmitted, peakIdleMs: 0}));

test('recent output across four scheduled samples permits an empty final drain', async () => {
  const clock = fakeClock();
  const steps: number[] = [];
  const drained = await collectIntervals({
    clock,
    start: 0,
    seconds: 31,
    sample: async (step) => {
      steps.push(step);
      return interval(1);
    },
    finish: async () => ({metrics: {panes: interval(0)}})
  });
  expect(steps).toEqual([0, 1, 2, 3]);
  expect(drained.duration).toBe(31_000);
});

test('the scheduler writes a failed transition before the next sample or drain', async () => {
  const clock = fakeClock();
  const events: unknown[] = [];
  const transition = {minimized: true, divider: {before: '40%', after: '40%'}};
  const task = collectIntervals({
    clock,
    start: 0,
    seconds: 70,
    sample: async (step) => {
      await scheduledTransition({
        step,
        elapsed: clock.now,
        writer: {writeSample: async (record) => void events.push(record)},
        perform: async () => (step === 0 ? {...transition, divider: {before: '20%', after: '40%'}} : transition)
      });
      return interval(1);
    },
    finish: async () => {
      throw new Error('unexpected final drain');
    }
  });
  await expect(task).rejects.toThrow('Divider did not move');
  expect(events).toEqual([
    {
      step: 6,
      elapsed: 60_000,
      recordType: 'transition-failure',
      transition,
      error: {name: 'Error', message: 'Divider did not move'}
    }
  ]);
});
