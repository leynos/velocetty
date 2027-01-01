/** @file Main-process backpressure aggregates, bounded warnings and barrier spans. */
import {describe, expect, test} from 'bun:test';

import {
  BackpressureDiagnostics,
  type BackpressureDebugEvent,
  type BackpressureObservation,
  type BackpressureWarning
} from '../../../app/runtime/output-diagnostics';
import {asSessionId} from '../../../app/utils/shared-ids';

const transition: BackpressureObservation = {
  uid: 'opaque-session',
  transition: 'paused',
  producedBytes: 540_000,
  acknowledgedBytes: 0,
  pendingBytes: 540_000
};

const createDiagnostics = (debugEnabled = false) => {
  let now = 0;
  const info: BackpressureObservation[] = [];
  const warn: BackpressureWarning[] = [];
  const debug: BackpressureDebugEvent[] = [];
  const diagnostics = new BackpressureDiagnostics({
    config: {debugEnabled},
    now: () => now,
    info: (event) => info.push(event),
    warn: (event) => warn.push(event),
    debug: (event) => debug.push(event)
  });
  return {
    diagnostics,
    info,
    warn,
    debug,
    advance: (milliseconds: number) => {
      now += milliseconds;
    }
  };
};

describe('BackpressureDiagnostics', () => {
  test('keeps bounded aggregates and rate-limits pause and resume logs', () => {
    const fixture = createDiagnostics();
    for (let index = 0; index < 10_000; index += 1) fixture.diagnostics.recordBackpressure(transition);

    expect(fixture.info).toHaveLength(1);
    expect(fixture.diagnostics.snapshot()).toEqual({
      pauses: 10_000,
      resumes: 0,
      reapplies: 0,
      invalidPayloads: 0,
      outOfRangeAcks: 0,
      mainOutputOffsetExhaustions: 0,
      rendererOutputOffsetExhaustions: 0,
      lastPendingBytes: 540_000,
      peakPendingBytes: 540_000,
      suppressedInfoLogs: 9999,
      suppressedWarningLogs: 0,
      suppressedBarrierSpans: 0
    });
    expect(JSON.stringify(fixture.diagnostics.snapshot())).not.toContain('opaque-session');

    fixture.advance(1000);
    fixture.diagnostics.recordBackpressure({...transition, transition: 'resumed', pendingBytes: 0});
    expect(fixture.info).toHaveLength(2);
    expect(fixture.diagnostics.snapshot().resumes).toBe(1);
    expect(fixture.diagnostics.snapshot().lastPendingBytes).toBe(0);
  });

  test('gates replacement details and emits suppressed counts in bounded debug summaries', () => {
    const disabled = createDiagnostics();
    disabled.diagnostics.recordBackpressure({...transition, transition: 'reapplied'});
    expect(disabled.debug).toEqual([]);

    const enabled = createDiagnostics(true);
    enabled.diagnostics.recordBackpressure({...transition, transition: 'reapplied'});
    enabled.diagnostics.recordBackpressure(transition);
    enabled.diagnostics.recordBackpressure({...transition, transition: 'resumed'});
    expect(enabled.debug).toContainEqual({...transition, transition: 'reapplied'});
    expect(enabled.debug.filter((event) => 'kind' in event)).toHaveLength(1);
    enabled.advance(1000);
    enabled.diagnostics.recordBackpressure({...transition, transition: 'resumed'});
    const summaries = enabled.debug.filter((event) => 'kind' in event);
    expect(summaries).toHaveLength(2);
    expect(summaries[1]).toMatchObject({suppressedInfoLogs: 1});
  });

  test('rate-limits rejected IPC warnings to validated UID and category fields', () => {
    const fixture = createDiagnostics(true);
    const uid = asSessionId('33f4a8f4-4f89-4bcf-b7e8-0c929a3799f2');
    fixture.diagnostics.recordRejectedIpc({category: 'invalid-payload', uid});
    fixture.diagnostics.recordRejectedIpc({category: 'invalid-payload'});
    fixture.diagnostics.recordRejectedIpc({category: 'out-of-range-ack', uid});
    expect(fixture.warn).toEqual([
      {category: 'invalid-payload', uid},
      {category: 'out-of-range-ack', uid}
    ]);
    expect(fixture.diagnostics.snapshot()).toMatchObject({
      invalidPayloads: 2,
      outOfRangeAcks: 1,
      suppressedWarningLogs: 1
    });

    fixture.advance(1000);
    fixture.diagnostics.recordRejectedIpc({category: 'invalid-payload'});
    const summaries = fixture.debug.filter((event) => 'kind' in event);
    expect(summaries.at(-1)).toMatchObject({suppressedWarningLogs: 1});
  });

  test('finishes bounded barrier spans once and keeps snapshot queries side-effect free', () => {
    const fixture = createDiagnostics(true);
    const finish = fixture.diagnostics.beginSessionOutputBarrier();
    fixture.advance(12.6);
    finish('barrier-emitted');
    finish('failed');

    expect(fixture.info).toEqual([]);
    expect(fixture.debug).toContainEqual({
      operation: 'session-output-barrier',
      outcome: 'barrier-emitted',
      elapsedMs: 13
    });
    const before = fixture.diagnostics.snapshot();
    const infoCount = fixture.info.length;
    const debugCount = fixture.debug.length;
    before.pauses = 20;
    expect(fixture.diagnostics.snapshot().pauses).toBe(0);
    expect(fixture.info).toHaveLength(infoCount);
    expect(fixture.debug).toHaveLength(debugCount);

    let clockCalls = 0;
    const disabled = new BackpressureDiagnostics({
      config: {debugEnabled: false},
      now: () => {
        clockCalls += 1;
        return 0;
      },
      info: () => {},
      debug: () => {}
    });
    disabled.beginSessionOutputBarrier()('session-closed');
    expect(clockCalls).toBe(0);
  });

  test('counts output offset exhaustion by side and emits only the fixed warning fields', () => {
    const fixture = createDiagnostics();
    fixture.diagnostics.recordRejectedIpc({category: 'output-offset-exhausted', side: 'main'});
    fixture.diagnostics.recordRejectedIpc({category: 'output-offset-exhausted', side: 'renderer'});
    expect(fixture.warn).toEqual([{category: 'output-offset-exhausted', side: 'main'}]);
    expect(fixture.diagnostics.snapshot()).toMatchObject({
      mainOutputOffsetExhaustions: 1,
      rendererOutputOffsetExhaustions: 1,
      suppressedWarningLogs: 1
    });
    expect(JSON.stringify(fixture.warn)).not.toContain('uid');

    fixture.advance(1000);
    fixture.diagnostics.recordRejectedIpc({category: 'output-offset-exhausted', side: 'renderer'});
    expect(fixture.warn.at(-1)).toEqual({category: 'output-offset-exhausted', side: 'renderer'});
  });
});
