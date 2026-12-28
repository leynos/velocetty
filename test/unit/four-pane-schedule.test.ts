/** @file Check the four-pane schedule's deadline and deferred marker failures. */
import {expect, test} from 'bun:test';
import {nextSampleDeadline, recordMissingWorkloadMarkers, waitUntil} from '../replay/four-pane/schedule';
import {sampleDue, workloadMarkerStatus} from '../replay/four-pane/qualification';

const workloadLines = ['▘▝▖▗', 'notcurses-demo', 'BAUD-CHAFA-2', 'EffectRegistry Demo'];

function workloadState(missing: number[] = []) {
  return workloadLines.map((line, index) => ({lines: missing.includes(index) ? [] : [line]}));
}

test('next sample deadline is bounded by the run duration', () => {
  expect(nextSampleDeadline({start: 2000, step: 0, seconds: 60})).toBe(12_000);
  expect(nextSampleDeadline({start: 2000, step: 5, seconds: 55})).toBe(57_000);
  expect(sampleDue({step: 6, elapsed: 55_000, seconds: 55})).toBe(false);
});

test('waitUntil repeats after an early wake using injected clock and sleep', async () => {
  let now = 0;
  const waits: number[] = [];

  await waitUntil({
    deadline: 10,
    clock: {
      now: () => now,
      sleep: async (milliseconds) => {
        waits.push(milliseconds);
        now += waits.length === 1 ? milliseconds - 1 : milliseconds;
      }
    }
  });

  expect(waits).toEqual([10, 1]);
  expect(now).toBe(10);
});

test('sample and final marker misses are recorded without weakening structure checks', () => {
  const incomplete: {step: number; reason: string}[] = [];
  const missingState = workloadMarkerStatus(workloadState([1]));

  expect(missingState).toEqual({status: 'incomplete', missing: ['Notcurses']});
  recordMissingWorkloadMarkers({incomplete, step: 2, checkpoint: 'sample', markers: missingState});
  expect(incomplete).toEqual([{step: 2, reason: 'sample workload markers missing: Notcurses'}]);

  const finalMissingState = workloadMarkerStatus(workloadState([3]));
  recordMissingWorkloadMarkers({incomplete, step: 3, checkpoint: 'final', markers: finalMissingState});
  expect(incomplete[1]).toEqual({step: 3, reason: 'final workload markers missing: dashboard'});
  expect(() => workloadMarkerStatus(workloadState().slice(0, 3))).toThrow('four visible');
});
