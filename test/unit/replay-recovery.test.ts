/**
 * @file Exercise partial recovery evidence and distinguish mounted pressure from telemetry lag.
 * The recovery driver records context pairs before its verdict. These fixtures keep stale telemetry separate from live pressure.
 */
import {expect, test} from 'bun:test';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  restoreAndSample,
  beforeReference,
  buildRecoveryReport,
  recoveryTelemetry,
  verifyRecoveryVerdict
} from '../replay/recovery';
import {recoveryEvidence} from '../replay/recovery-evidence';
import {settledContexts} from '../replay/settled-contexts';
import {assertPressure} from '../replay/recovery-verdict';
import {sampledPeak, retainCount, type ContextSeries} from '../replay/pressure';
import manifest from '../replay/fixtures/synthetic-v1/manifest.json';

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
      expect(JSON.parse(await progress()).samples).toEqual([]);
      await journal.stage('restore');
      written.resolve();
    }
    async function parserTimeout() {
      await written.promise;
      throw new Error('parser timeout');
    }
    const run = restoreAndSample(async () => {}, capture, parserTimeout);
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

test('a peak seen only by the restore sampler exceeds the cap', () => {
  const peak = sampledPeak(1, 1, 2, [{mounted: 1, reported: 1, unownedWebGL: 0}]);
  expect(peak).toBe(2);
  expect(() =>
    assertPressure({
      mode: 'hidden',
      panes: 1,
      contexts: 1,
      restoredContexts: 1,
      counts: [1],
      restoreCounts: [1],
      sampledPeak: peak,
      evictions: 0
    })
  ).toThrow('Live WebGL cap exceeded');
});

test('eviction counts and telemetry disagreement are independent', () => {
  const environment = {fallbacks: {'pool-evicted': 3, other: 10}, contexts: {current: 2}};
  expect(recoveryTelemetry(environment, 1)).toEqual({evictions: 3, telemetryMismatch: true});
  expect(recoveryTelemetry({...environment, fallbacks: {}}, 2)).toEqual({evictions: 0, telemetryMismatch: false});
});

test('reference reset waits for the last settled reading', async () => {
  const events: string[] = [];
  const observed = Promise.withResolvers<void>();
  const run = beforeReference(
    async () => {
      await observed.promise;
      events.push('settled');
      return 7;
    },
    async () => {
      events.push('reference');
      return 8;
    }
  );
  expect(events).toEqual([]);
  observed.resolve();
  expect(await run).toEqual({scenario: 7, reference: 8});
  expect(events).toEqual(['settled', 'reference']);
});

test('report construction uses supplied font observations without a live browser', () => {
  const frame = {signature: {cells: 'abc', picture: 'xyz'}, state: {cursor: [1, 2]}};
  // Provide only recorded values. A browser or CDP call has no usable receiver here.
  const observed = {
    frames: [{hash: 'xyz', elapsed: 4}],
    recovered: frame,
    pressure: {counts: [1], observations: 1, schedule: []},
    environment: {fallbacks: {'pool-evicted': 2}, contexts: {current: 1}},
    restoredContexts: 1
  };
  const fonts = [{familyName: 'Fixture', postScriptName: 'Fixture', glyphCount: 1, isCustomFont: false}];
  const {report} = buildRecoveryReport('hidden', fonts, observed, frame);
  expect(report.platformFonts).toBe(fonts);
  expect(report.after.cursor).toEqual([1, 2]);
  expect(report.latency).toBe(4);
  expect(report.evictions).toBe(2);
});

test('recovery journal retains a measured report before a failing verdict', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'recovery-report-'));
  try {
    const journal = recoveryEvidence(dir, 'over-pool');
    await journal.report({mode: 'over-pool', sampledPeak: 2});
    expect(() =>
      assertPressure({
        mode: 'over-pool',
        panes: 2,
        contexts: 1,
        restoredContexts: 1,
        counts: [1, 2],
        evictions: 1
      })
    ).toThrow('Live WebGL cap exceeded');
    const saved = await readFile(path.join(dir, 'over-pool.json'), 'utf8');
    expect(JSON.parse(saved)).toEqual({
      mode: 'over-pool',
      sampledPeak: 2
    });
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('recovery verdict rejects pressure, missing eviction, stale pixels and wrong delivery', async () => {
  const trace = await readFile(new URL('../replay/fixtures/synthetic-v1/trace.bin', import.meta.url));
  const state = {writes: [{data: trace.toString('utf8')}], lines: [{text: manifest.finalSentinel}]};
  const signature = {cells: 'cells', picture: 'current'};
  const frame = {state, signature};
  const report = {
    mode: 'over-pool' as const,
    panes: 2,
    contexts: 1,
    restoredContexts: 1,
    counts: [1],
    restoreCounts: [1],
    sampledPeak: 1,
    evictions: 1
  };
  const check = (changes: Partial<typeof report> = {}, recovered = frame) =>
    verifyRecoveryVerdict({report: {...report, ...changes}, recovered, reference: frame});
  expect(check).not.toThrow();
  expect(() => check({counts: [1, 2, 1]})).toThrow('Live WebGL cap exceeded');
  expect(() => check({evictions: 0})).toThrow('No WebGL eviction reported');
  expect(() => check({}, {...frame, signature: {...signature, picture: 'stale'}})).toThrow('mismatch');
  expect(() => check({}, {...frame, state: {...state, writes: [{data: 'corrupt'}]}})).toThrow(
    'Recovery delivery mismatch'
  );
});
