/** @file Exercise partial recovery evidence and distinguish mounted pressure from telemetry lag. */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {observeRestore} from '../replay/recovery';
import {recoveryEvidence} from '../replay/recovery-evidence';
import {settledContexts} from '../replay/settled-contexts';
import {assertPressure, retainCount, type ContextSeries} from '../replay/pressure';

test('an interrupted restore retains completed crops and the current recovery stage', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'restore-'));
  try {
    const journal = recoveryEvidence(dir, 'hidden');
    const progress = () => readFile(path.join(dir, 'hidden-progress.json'), 'utf8');
    await journal.stage('restore');
    const frame = {image: Buffer.from('image'), hash: 'h', elapsed: 42};
    const written = Promise.withResolvers<void>();
    async function capture() {
      await journal.sample(frame);
      written.resolve();
    }
    async function parserTimeout() {
      await written.promise;
      throw new Error('parser timeout');
    }
    const run = observeRestore(async () => {}, capture, parserTimeout);
    await expect(run).rejects.toThrow('parser timeout');
    expect(JSON.parse(await progress())).toEqual({
      mode: 'hidden',
      stage: 'restore',
      samples: [{hash: 'h', elapsed: 42}]
    });
    expect(await readFile(path.join(dir, 'hidden-sample-0.png'))).toEqual(frame.image);
    for (let i = 1; i < 8; i++) await journal.sample(frame);
    await expect(journal.sample(frame)).rejects.toThrow('limit');
    await journal.stage('reference');
    const evidence = JSON.parse(await progress());
    expect(evidence.stage).toBe('reference');
    expect(evidence.samples).toHaveLength(8);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

function observations(counts: number[]) {
  return settledContexts(
    async () => {
      const current = counts.shift();
      if (current === undefined) throw new Error('Unexpected extra sample');
      return [1, {contexts: {current, peak: 2}, unownedWebGL: current - 1}];
    },
    async () => {}
  );
}

test('three matching pairs settle even if a stale registry entry remains', async () => {
  const stable = await observations([1, 2, 2, 2]);
  expect(stable.pairs).toHaveLength(4);
  expect(stable.restoredContexts).toBe(1);
  expect(stable.environment.unownedWebGL).toBe(1);
  expect(stable.environment.contexts.current).toBe(2);
  const lag = await observations([2, 1, 1, 1]);
  expect(lag.environment.contexts.current).toBe(1);
});

test('unstable observations cannot certify a settled count', async () => {
  const counts = Array.from({length: 12}, (_, i) => 1 + (i % 2));
  await expect(observations(counts)).rejects.toThrow('did not settle');
});

test('a transient excess during restoration fails despite one settled context', () => {
  const report = {
    mode: 'over-pool' as const,
    contexts: 1,
    panes: 2,
    evictions: 1,
    counts: [1],
    restoreCounts: [1, 2, 1],
    restoredContexts: 1
  };
  expect(() => assertPressure(report)).toThrow('cap exceeded');
});

test('the bounded series retains late peaks for the pressure check', () => {
  const series: ContextSeries = {counts: [], peak: 0, observations: 0};
  for (let i = 0; i < 120; i++) retainCount(series, 1);
  retainCount(series, 2);
  expect(series.counts).toHaveLength(120);
  expect(series.observations).toBe(121);
  const report = {
    mode: 'hidden' as const,
    contexts: 1,
    panes: 1,
    evictions: 0,
    counts: series.counts,
    sampledPeak: series.peak,
    restoredContexts: 1
  };
  expect(() => assertPressure(report)).toThrow('cap exceeded');
});
