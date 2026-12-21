/** @file Independent restore metric aggregation and rate-limited log adapters. */
import {expect, test} from 'bun:test';
import {RestoreMetrics} from '../../lib/utils/restore-metrics';
import {RestoreLogger, type RestoreLog} from '../../lib/utils/restore-logger';
import {RestoreDiagnostics} from '../../lib/utils/restore-diagnostics';
import {createTerminalOutputReporter} from '../../lib/utils/output-reporter';
import {TerminalOutput} from '../../lib/utils/terminal-output';
const noop = () => {};
const timeout = {kind: 'timeout', token: 1, target: 12, completed: 8, latencyMs: 2000} as const;

test('metrics aggregate outcomes and latency without logging or session labels', () => {
  const metrics = new RestoreMetrics();
  metrics.record(timeout);
  metrics.record({kind: 'revealed', token: 2, target: 12, completed: 12, latencyMs: 15});
  metrics.record({kind: 'closed', token: 2, target: 12, completed: 12});
  expect(metrics.snapshot()).toEqual({
    outcomes: {timeout: 1, revealed: 1, closed: 1},
    latency: {count: 2, totalMs: 2015, maxMs: 2000}
  });
  const snapshot = metrics.snapshot();
  snapshot.outcomes.timeout = 100;
  expect(metrics.snapshot().outcomes.timeout).toBe(1);
});

test('logger warns without debugging and bounds repeated warnings', () => {
  let now = 0;
  const warnings: RestoreLog[] = [];
  const details: RestoreLog[] = [];
  const logger = new RestoreLogger({
    config: {debugEnabled: false},
    now: () => now,
    warn: (event) => warnings.push(event),
    debug: (event) => details.push(event)
  });
  const event = {...timeout, sequence: 1, restoreCount: 1, revealCount: 0, timeoutCount: 1};
  for (let index = 0; index < 10_000; index++) logger.record('opaque', event);
  expect(warnings).toHaveLength(1);
  expect(logger.suppressedTimeoutLogs).toBe(9999);
  expect(warnings[0]).toEqual({uid: 'opaque', ...timeout});
  expect(details).toEqual([]);
  now = 1000;
  logger.record('opaque', event);
  expect(warnings).toHaveLength(2);
});

test('composed timeout reporting updates metrics and warnings with debugging disabled', () => {
  const warnings: RestoreLog[] = [];
  const diagnostics = new RestoreDiagnostics({
    config: {debugEnabled: false},
    now: () => 0,
    warn: (event) => warnings.push(event),
    debug: noop
  });
  let now = 0;
  let expire = noop;
  const output = new TerminalOutput(
    (callback) => {
      expire = callback;
      return noop;
    },
    {now: () => now, report: createTerminalOutputReporter((event) => diagnostics.recordRestore('opaque', event))}
  );
  output.updateVisibility(false, noop);
  output.updateVisibility(true, noop);
  now = 2000;
  expire();
  expect(warnings).toHaveLength(1);
  expect(diagnostics.snapshot().outcomes.timeout).toBe(1);
  expect(JSON.stringify(diagnostics.snapshot())).not.toContain('opaque');
  output.close();
});

test('logger retains enriched counters only in opt-in details', () => {
  const details: RestoreLog[] = [];
  const logger = new RestoreLogger({
    config: {debugEnabled: true},
    now: () => 0,
    warn: noop,
    debug: (event) => details.push(event)
  });
  const report = createTerminalOutputReporter((event) => logger.record('opaque', event));
  report({kind: 'requested', token: 1, received: 0, completed: 0});
  expect(details[0]).toMatchObject({sequence: 1, restoreCount: 1, revealCount: 0, timeoutCount: 0});
});
