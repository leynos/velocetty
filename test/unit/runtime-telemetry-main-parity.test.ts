/** @file Check both telemetry consumers against independent numeric requirements. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import * as packaged from '../../app/constants/runtime-telemetry';
import * as shared from '../../shared/src/constants/runtime-telemetry';
import {BackpressureMetrics} from '../../app/runtime/output-diagnostics';
import {RestoreMetrics} from '../../lib/utils/restore-metrics';

const maxSafeMetric = Number.MAX_SAFE_INTEGER;
const metricSample = fc.oneof(
  fc.double(),
  fc.constantFrom(-Infinity, Infinity, Number.NaN, 0.25, -0, Number.MAX_VALUE)
);

const oracleMetric = (value: number): number =>
  Number.isFinite(value) ? Math.min(maxSafeMetric, Math.max(value, 0)) : 0;

const oracleIncrement = (value: number): number => Math.min(maxSafeMetric, value + 1);

for (const policy of [packaged, shared]) {
  test(`PTY thresholds in ${policy === packaged ? 'main' : 'renderer'} follow roadmap 2.2.2`, () => {
    expect(policy.PTY_BATCH_DURATION_MS).toBe(16);
    expect(policy.PTY_BATCH_MAX_BYTES).toBe(204_800);
    expect(policy.LONG_FRAME_THRESHOLD_MS).toBe(16);
  });
}

const initialRestoreModel = () => ({
  outcomes: {revealed: 0, timeout: 0, closed: 0},
  latency: {count: 0, totalMs: 0, maxMs: 0}
});
function recordOutcome(
  rendererModel: ReturnType<typeof initialRestoreModel>,
  sample: {kind: string; latencyMs: number}
) {
  switch (sample.kind) {
    case 'revealed':
    case 'timeout':
    case 'closed': {
      break;
    }
    default: {
      return;
    }
  }

  rendererModel.outcomes[sample.kind] = oracleIncrement(rendererModel.outcomes[sample.kind]);
  if (sample.kind !== 'closed') {
    const latencyMs = oracleMetric(sample.latencyMs);
    rendererModel.latency.count = oracleIncrement(rendererModel.latency.count);
    rendererModel.latency.totalMs = oracleMetric(rendererModel.latency.totalMs + latencyMs);
    rendererModel.latency.maxMs = Math.max(rendererModel.latency.maxMs, latencyMs);
  }
}

const telemetryEvent = fc.record({
  transition: fc.constantFrom('paused' as const, 'resumed' as const, 'reapplied' as const),
  kind: fc.constantFrom(
    'requested' as const,
    'barrier' as const,
    'revealed' as const,
    'timeout' as const,
    'closed' as const
  ),
  producedBytes: metricSample,
  acknowledgedBytes: metricSample,
  pendingBytes: metricSample,
  latencyMs: metricSample
});

test('both consumers match the independent model after every generated event', () => {
  fc.assert(
    fc.property(fc.array(telemetryEvent, {minLength: 1, maxLength: 50}), (events) => {
      const main = new BackpressureMetrics();
      const renderer = new RestoreMetrics();
      const mainModel = {
        pauses: 0,
        resumes: 0,
        reapplies: 0,
        invalidPayloads: 0,
        outOfRangeAcks: 0,
        mainOutputOffsetExhaustions: 0,
        rendererOutputOffsetExhaustions: 0,
        lastPendingBytes: 0,
        peakPendingBytes: 0
      };
      const rendererModel = initialRestoreModel();

      for (const [index, sample] of events.entries()) {
        const pendingBytes = oracleMetric(sample.pendingBytes);
        mainModel.lastPendingBytes = pendingBytes;
        mainModel.peakPendingBytes = Math.max(mainModel.peakPendingBytes, pendingBytes);
        if (sample.transition === 'paused') mainModel.pauses = oracleIncrement(mainModel.pauses);
        else if (sample.transition === 'resumed') mainModel.resumes = oracleIncrement(mainModel.resumes);
        else mainModel.reapplies = oracleIncrement(mainModel.reapplies);

        expect(
          main.record({
            uid: `session-${index}`,
            transition: sample.transition,
            producedBytes: sample.producedBytes,
            acknowledgedBytes: sample.acknowledgedBytes,
            pendingBytes: sample.pendingBytes
          })
        ).toEqual({
          uid: `session-${index}`,
          transition: sample.transition,
          producedBytes: oracleMetric(sample.producedBytes),
          acknowledgedBytes: oracleMetric(sample.acknowledgedBytes),
          pendingBytes
        });
        expect(main.snapshot()).toEqual(mainModel);

        if (sample.kind === 'requested') {
          renderer.record({kind: 'requested', token: index + 1, completed: 0, received: 0});
        } else {
          renderer.record({
            kind: sample.kind,
            token: index + 1,
            completed: 0,
            target: 0,
            latencyMs: sample.latencyMs
          });
        }
        recordOutcome(rendererModel, sample);
        expect(renderer.snapshot()).toEqual(rendererModel);
      }
    }),
    {seed: 360, numRuns: 250}
  );
});

test('both consumers saturate their own counters at the safe-integer boundary', () => {
  const main = new BackpressureMetrics();
  const renderer = new RestoreMetrics();

  // Seed otherwise unreachable aggregate state so the test reaches the real consumers.
  expect(Reflect.set(main, 'pauses', maxSafeMetric - 1)).toBe(true);
  expect(Reflect.set(main, 'resumes', maxSafeMetric)).toBe(true);
  expect(Reflect.set(main, 'reapplies', maxSafeMetric - 1)).toBe(true);
  expect(Reflect.set(main, 'invalidPayloads', maxSafeMetric - 1)).toBe(true);
  expect(Reflect.set(main, 'outOfRangeAcks', maxSafeMetric)).toBe(true);
  expect(Reflect.set(main, 'mainOutputOffsetExhaustions', maxSafeMetric - 1)).toBe(true);
  expect(Reflect.set(main, 'rendererOutputOffsetExhaustions', maxSafeMetric)).toBe(true);
  expect(
    Reflect.set(renderer, 'outcomes', {
      revealed: maxSafeMetric - 1,
      timeout: maxSafeMetric,
      closed: maxSafeMetric - 1
    })
  ).toBe(true);
  expect(
    Reflect.set(renderer, 'latency', {
      count: maxSafeMetric - 1,
      totalMs: maxSafeMetric - 1,
      maxMs: maxSafeMetric - 1
    })
  ).toBe(true);

  main.record({uid: 'near-ceiling', transition: 'paused', producedBytes: 0, acknowledgedBytes: 0, pendingBytes: 0});
  main.record({uid: 'near-ceiling', transition: 'resumed', producedBytes: 0, acknowledgedBytes: 0, pendingBytes: 0});
  main.record({uid: 'near-ceiling', transition: 'reapplied', producedBytes: 0, acknowledgedBytes: 0, pendingBytes: 0});
  main.recordWarning({category: 'invalid-payload'});
  main.recordWarning({category: 'out-of-range-ack'});
  main.recordWarning({category: 'output-offset-exhausted', side: 'main'});
  main.recordWarning({category: 'output-offset-exhausted', side: 'renderer'});
  expect(main.snapshot()).toMatchObject({
    pauses: maxSafeMetric,
    resumes: maxSafeMetric,
    reapplies: maxSafeMetric,
    invalidPayloads: maxSafeMetric,
    mainOutputOffsetExhaustions: maxSafeMetric,
    rendererOutputOffsetExhaustions: maxSafeMetric,
    outOfRangeAcks: maxSafeMetric
  });

  renderer.record({kind: 'revealed', token: 1, completed: 0, target: 0, latencyMs: 2});
  renderer.record({kind: 'timeout', token: 2, completed: 0, target: 0, latencyMs: 2});
  renderer.record({kind: 'closed', token: 3, completed: 0, target: 0, latencyMs: 2});
  expect(renderer.snapshot()).toEqual({
    outcomes: {revealed: maxSafeMetric, timeout: maxSafeMetric, closed: maxSafeMetric},
    latency: {count: maxSafeMetric, totalMs: maxSafeMetric, maxMs: maxSafeMetric - 1}
  });
});

test('generated consumer traces preserve their model near the saturation boundary', () => {
  const event = fc.record({
    transition: fc.constantFrom('paused' as const, 'resumed' as const, 'reapplied' as const),
    kind: fc.constantFrom('revealed' as const, 'timeout' as const, 'closed' as const),
    latencyMs: fc.double({min: 0, max: 100})
  });

  fc.assert(
    fc.property(fc.integer({min: 0, max: 64}), fc.array(event, {minLength: 1, maxLength: 100}), (room, events) => {
      const main = new BackpressureMetrics();
      const renderer = new RestoreMetrics();
      const initialValue = maxSafeMetric - room;
      expect(Reflect.set(main, 'pauses', initialValue)).toBe(true);
      expect(Reflect.set(renderer, 'outcomes', {revealed: initialValue, timeout: 0, closed: 0})).toBe(true);
      expect(Reflect.set(renderer, 'latency', {count: initialValue, totalMs: initialValue, maxMs: 0})).toBe(true);
      const mainModel = {
        pauses: initialValue,
        resumes: 0,
        reapplies: 0,
        invalidPayloads: 0,
        outOfRangeAcks: 0,
        mainOutputOffsetExhaustions: 0,
        rendererOutputOffsetExhaustions: 0,
        lastPendingBytes: 0,
        peakPendingBytes: 0
      };
      const rendererModel = {
        outcomes: {revealed: initialValue, timeout: 0, closed: 0},
        latency: {count: initialValue, totalMs: initialValue, maxMs: 0}
      };

      for (const [index, sample] of events.entries()) {
        if (sample.transition === 'paused') mainModel.pauses = oracleIncrement(mainModel.pauses);
        else if (sample.transition === 'resumed') mainModel.resumes = oracleIncrement(mainModel.resumes);
        else mainModel.reapplies = oracleIncrement(mainModel.reapplies);
        main.record({
          uid: `near-ceiling-${index}`,
          transition: sample.transition,
          producedBytes: 0,
          acknowledgedBytes: 0,
          pendingBytes: 0
        });
        expect(main.snapshot()).toEqual(mainModel);

        renderer.record({kind: sample.kind, token: index + 1, completed: 0, target: 0, latencyMs: sample.latencyMs});
        rendererModel.outcomes[sample.kind] = oracleIncrement(rendererModel.outcomes[sample.kind]);
        if (sample.kind !== 'closed') {
          const latencyMs = oracleMetric(sample.latencyMs);
          rendererModel.latency.count = oracleIncrement(rendererModel.latency.count);
          rendererModel.latency.totalMs = oracleMetric(rendererModel.latency.totalMs + latencyMs);
          rendererModel.latency.maxMs = Math.max(rendererModel.latency.maxMs, latencyMs);
        }
        expect(renderer.snapshot()).toEqual(rendererModel);
      }
    }),
    {seed: 36_000, numRuns: 100}
  );
});
