/** @file Always-on bounded output metrics and rate-limited transition logs. */
import {expect, test} from 'bun:test';
import {TerminalOutput} from '../../lib/utils/terminal-output';
import {createTerminalOutputReporter} from '../../lib/utils/output-reporter';
import {
  OutputDiagnostics,
  readOutputDiagnosticsConfig,
  type OutputDiagnosticLog
} from '../../app/runtime/output-diagnostics';

const noop = () => {};

function fixture(debugEnabled = false) {
  let now = 0;
  const info: OutputDiagnosticLog[] = [];
  const warn: OutputDiagnosticLog[] = [];
  const debug: OutputDiagnosticLog[] = [];
  const diagnostics = new OutputDiagnostics({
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
    advance: (ms: number) => {
      now += ms;
    }
  };
}
const transition = {
  uid: 'opaque',
  transition: 'paused',
  producedBytes: 540_000,
  acknowledgedBytes: 0,
  pendingBytes: 540_000
} as const;

test('timeouts warn and metrics update with debug disabled', () => {
  const f = fixture();
  f.diagnostics.recordRestore('opaque', {kind: 'timeout', token: 1, target: 12, completed: 8, latencyMs: 2000});
  expect(f.warn).toEqual([{uid: 'opaque', kind: 'timeout', token: 1, target: 12, completed: 8, latencyMs: 2000}]);
  f.diagnostics.recordRestore('opaque', {kind: 'revealed', token: 2, completed: 12, latencyMs: 15});
  f.diagnostics.recordRestore('opaque', {kind: 'closed', token: 2, completed: 12});
  expect(f.diagnostics.snapshot().outcomes).toEqual({timeout: 1, revealed: 1, closed: 1});
  expect(f.diagnostics.snapshot().latency).toEqual({count: 2, totalMs: 2015, maxMs: 2000});
  expect(f.debug).toEqual([]);
});

test('large bursts retain bounded aggregate fields and rate-limit transition logging', () => {
  const f = fixture();
  for (let index = 0; index < 10_000; index++) {
    f.diagnostics.recordBackpressure(transition);
    f.diagnostics.recordRestore('opaque', {kind: 'timeout', token: index, completed: 0, latencyMs: 2000});
  }
  expect(f.info).toHaveLength(1);
  expect(f.warn).toHaveLength(1);
  const snapshot = f.diagnostics.snapshot();
  expect(snapshot.pauses).toBe(10_000);
  expect(snapshot.outcomes.timeout).toBe(10_000);
  expect(snapshot.suppressedInfoLogs).toBe(9999);
  expect(snapshot.suppressedTimeoutLogs).toBe(9999);
  expect(JSON.stringify(snapshot)).not.toContain('opaque');
  expect(snapshot.peakPendingBytes).toBe(540_000);
  f.advance(1000);
  f.diagnostics.recordBackpressure({...transition, transition: 'resumed', acknowledgedBytes: 540_000, pendingBytes: 0});
  expect(f.info).toHaveLength(2);
  expect(f.diagnostics.snapshot().resumes).toBe(1);
  expect(f.diagnostics.snapshot().lastPendingBytes).toBe(0);
});

test('debug configuration is explicit and aggregate snapshots cannot mutate stored metrics', () => {
  expect(readOutputDiagnosticsConfig({})).toEqual({debugEnabled: false});
  expect(readOutputDiagnosticsConfig({VELOCETTY_OUTPUT_DEBUG: '1'})).toEqual({debugEnabled: true});
  const f = fixture(true);
  const report = createTerminalOutputReporter((event) => f.diagnostics.recordRestore('opaque', event));
  report({kind: 'requested', token: 1, received: 0, completed: 0});
  report({kind: 'revealed', token: 1, target: 0, completed: 0, latencyMs: 1});
  expect(f.debug).toHaveLength(2);
  expect(f.debug[1]).toMatchObject({sequence: 2, restoreCount: 1, revealCount: 1, timeoutCount: 0});
  const snapshot = f.diagnostics.snapshot();
  snapshot.outcomes.timeout = 100;
  expect(f.diagnostics.snapshot().outcomes.timeout).toBe(0);
});

test('the composed timeout reporter warns and updates aggregates without debug logging', () => {
  const f = fixture();
  let now = 0;
  let expire = noop;
  const output = new TerminalOutput(
    (callback) => {
      expire = callback;
      return noop;
    },
    {
      now: () => now,
      report: createTerminalOutputReporter((event) => f.diagnostics.recordRestore('opaque', event))
    }
  );
  output.updateVisibility(false, () => {});
  output.updateVisibility(true, () => {});
  now = 2000;
  expire();
  expect(f.warn).toHaveLength(1);
  expect(f.warn[0]).toMatchObject({uid: 'opaque', kind: 'timeout', completed: 0, latencyMs: 2000});
  expect(f.diagnostics.snapshot().outcomes.timeout).toBe(1);
  expect(f.debug).toEqual([]);
  output.close();
});
