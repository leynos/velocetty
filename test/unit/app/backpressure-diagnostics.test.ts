/** @file Main-process backpressure aggregates and transition logging. */
import {describe, expect, test} from 'bun:test';

import {BackpressureDiagnostics, type BackpressureObservation} from '../../../app/runtime/output-diagnostics';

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
  const debug: BackpressureObservation[] = [];
  const diagnostics = new BackpressureDiagnostics({
    config: {debugEnabled},
    now: () => now,
    info: (event) => info.push(event),
    debug: (event) => debug.push(event)
  });
  return {
    diagnostics,
    info,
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
      lastPendingBytes: 540_000,
      peakPendingBytes: 540_000,
      suppressedInfoLogs: 9999
    });
    expect(JSON.stringify(fixture.diagnostics.snapshot())).not.toContain('opaque-session');

    fixture.advance(1000);
    fixture.diagnostics.recordBackpressure({...transition, transition: 'resumed', pendingBytes: 0});
    expect(fixture.info).toHaveLength(2);
    expect(fixture.diagnostics.snapshot().resumes).toBe(1);
    expect(fixture.diagnostics.snapshot().lastPendingBytes).toBe(0);
  });

  test('only emits PTY replacement details when debug diagnostics are enabled', () => {
    const disabled = createDiagnostics();
    disabled.diagnostics.recordBackpressure({...transition, transition: 'reapplied'});
    expect(disabled.debug).toEqual([]);

    const enabled = createDiagnostics(true);
    enabled.diagnostics.recordBackpressure({...transition, transition: 'reapplied'});
    expect(enabled.debug).toEqual([{...transition, transition: 'reapplied'}]);
    expect(enabled.diagnostics.snapshot().reapplies).toBe(1);
  });
});
