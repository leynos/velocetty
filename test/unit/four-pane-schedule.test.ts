/** @file Check the four-pane schedule's deadline and deferred marker failures. */
import {expect, test} from 'bun:test';
import {markerFailures, scheduledSampleFailures} from '../replay/four-pane/sample-policy';
import {assessFinalState, assembleSoakSummary, nextSampleDeadline, waitUntil} from '../replay/four-pane/schedule';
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
  incomplete.push(...markerFailures({step: 2, checkpoint: 'sample', markers: missingState}));
  expect(incomplete).toEqual([{step: 2, reason: 'sample workload markers missing: Notcurses'}]);

  const finalMissingState = workloadMarkerStatus(workloadState([3]));
  incomplete.push(...markerFailures({step: 3, checkpoint: 'final', markers: finalMissingState}));
  expect(incomplete[1]).toEqual({step: 3, reason: 'final workload markers missing: dashboard'});
  expect(() => workloadMarkerStatus(workloadState().slice(0, 3))).toThrow('four visible');
});

test('a scheduled step keeps restore, workload and presentation failures in order', () => {
  const failures = scheduledSampleFailures({
    step: 6,
    restoreGlyphFailure: 'Notcurses glyph missing',
    markers: workloadMarkerStatus(workloadState([1])),
    presented: []
  });
  expect(failures).toHaveLength(3);
  expect(failures[0]).toEqual({step: 6, reason: 'Restore selected glyphs incomplete: Notcurses glyph missing'});
  expect(failures[1]).toEqual({step: 6, reason: 'sample workload markers missing: Notcurses'});
  expect(failures[2]).toMatchObject({step: 6});
  expect(failures[2]?.reason).toContain('four');
});

function finalPanes(missing: number[] = []) {
  return workloadLines.map((line, index) => ({
    uid: `pane-${index}`,
    generation: 1,
    lines: missing.includes(index) ? [] : [line],
    cols: 80,
    rows: 24,
    webgl: true,
    dom: false,
    canvas: false
  }));
}

test('final assessment returns marker failures without changing pane state', () => {
  const state = finalPanes([3]);
  const before = structuredClone(state);
  const result = assessFinalState({state, contexts: 2, step: 6});
  expect(result.stateMarkers).toEqual({status: 'incomplete', missing: ['dashboard']});
  expect(result.failures).toEqual([{step: 6, reason: 'final workload markers missing: dashboard'}]);
  expect(state).toEqual(before);
});

test('summary assembly preserves explicit final state and does not mutate collections', () => {
  const incompleteSamples = [{step: 2, reason: 'sample incomplete'}];
  const timings = [10, 20];
  const presentations = [10];
  const paneReturnToViewportMs = [30];
  const hashes = ['capture-hash'];
  const final = {stateMarkers: workloadMarkerStatus(finalPanes()), state: finalPanes()};
  const result = assembleSoakSummary({
    duration: 60_000,
    incompleteSamples,
    points: [],
    presentations,
    timings,
    paneReturnToViewportMs,
    hashes,
    final
  });
  expect(result).toMatchObject({
    duration: 60_000,
    incompleteSamples,
    presentation: {count: 1, p50: 10, p95: 10, p99: 10},
    unobserved: 1,
    inputToTwoFrames: {count: 2, p50: 10, p95: 20, p99: 20},
    paneReturnToViewportMs: {count: 1, p50: 30, p95: 30, p99: 30},
    hashes,
    final
  });
  expect(incompleteSamples).toEqual([{step: 2, reason: 'sample incomplete'}]);
  expect(timings).toEqual([10, 20]);
  expect(presentations).toEqual([10]);
  expect(paneReturnToViewportMs).toEqual([30]);
  expect(hashes).toEqual(['capture-hash']);
});
