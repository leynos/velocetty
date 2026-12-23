/** @file Independent restore metric aggregation and rate-limited log adapters. */
import {expect, test} from 'bun:test';
import {RestoreMetrics} from '../../lib/utils/restore-metrics';
import {RestoreLogger, type RestoreLog, type RestoreDebugLog} from '../../lib/utils/restore-logger';
import {RestoreDiagnostics} from '../../lib/utils/restore-diagnostics';
import {createTerminalOutputReporter} from '../../lib/utils/output-reporter';
import {TerminalOutput} from '../../lib/utils/terminal-output';
const noop = () => {};
const timeout = {kind: 'timeout', token: 1, target: 12, completed: 8, latencyMs: 2000} as const;

test('metrics aggregate outcomes and latency without logging or session labels', () => {
  const metrics = new RestoreMetrics();
  metrics.record(timeout);
  metrics.record({kind: 'revealed', token: 2, target: 12, completed: 12, latencyMs: 15});
  metrics.record({kind: 'closed', token: 2, target: 12, completed: 12, latencyMs: 0});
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
  const details: RestoreDebugLog[] = [];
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
  const details: RestoreDebugLog[] = [];
  const logger = new RestoreLogger({
    config: {debugEnabled: true},
    now: () => 0,
    warn: noop,
    debug: (event) => details.push(event)
  });
  const report = createTerminalOutputReporter((event) => logger.record('opaque', event));
  report({kind: 'requested', token: 1, received: 0, completed: 0});
  expect(details.find((event) => event.kind === 'requested')).toMatchObject({
    sequence: 1,
    restoreCount: 1,
    revealCount: 0,
    timeoutCount: 0
  });
});

test('diagnostic snapshots are detached queries with no reporting effects', () => {
  const reports: unknown[] = [];
  const diagnostics = new RestoreDiagnostics({
    config: {debugEnabled: true},
    now: () => 0,
    warn: (event) => reports.push(event),
    debug: (event) => reports.push(event)
  });
  createTerminalOutputReporter((event) => diagnostics.recordRestore('opaque', event))(timeout);
  const before = diagnostics.snapshot();
  const calls = reports.length;
  const detached = diagnostics.snapshot();
  detached.outcomes.timeout = 900;
  detached.latency.totalMs = 900;
  expect(diagnostics.snapshot()).toEqual(before);
  expect(reports).toHaveLength(calls);
});

test('debug reports bounded spans and rate-limited aggregate summaries', () => {
  let now = 0;
  const events: RestoreDebugLog[] = [];
  const diagnostics = new RestoreDiagnostics({
    config: {debugEnabled: true},
    now: () => now,
    warn: noop,
    debug: (event) => events.push(event)
  });
  const report = createTerminalOutputReporter((event) => diagnostics.recordRestore('opaque', event));
  report({kind: 'requested', token: 1, received: 12, completed: 0});
  now = 20;
  report({kind: 'barrier', token: 1, target: 12, completed: 0, latencyMs: 20});
  now = 40;
  report({kind: 'revealed', token: 1, target: 12, completed: 12, latencyMs: 40});
  expect(events.filter((event) => event.kind === 'span')).toEqual([
    {kind: 'span', uid: 'opaque', token: 1, operation: 'restore', phase: 'begin'},
    {kind: 'span', uid: 'opaque', token: 1, operation: 'barrier-round-trip', phase: 'begin'},
    {
      kind: 'span',
      uid: 'opaque',
      token: 1,
      operation: 'barrier-round-trip',
      phase: 'finish',
      outcome: 'received',
      elapsedMs: 20
    },
    {kind: 'span', uid: 'opaque', token: 1, operation: 'restore', phase: 'finish', outcome: 'revealed', elapsedMs: 40}
  ]);
  expect(events.filter((event) => event.kind === 'summary')).toHaveLength(1);
  report(timeout);
  report(timeout);
  now = 1040;
  report(timeout);
  const summaries = events.filter((event) => event.kind === 'summary');
  expect(summaries).toHaveLength(2);
  expect(summaries[1]).toMatchObject({outcomes: {timeout: 3, revealed: 1}, suppressedTimeoutLogs: 1});
});

test('live restore spans close once on re-hide and do not reopen after completion', () => {
  let now = 0;
  const events: RestoreDebugLog[] = [];
  const diagnostics = new RestoreDiagnostics({
    config: {debugEnabled: true},
    now: () => now,
    warn: noop,
    debug: (event) => events.push(event)
  });
  const output = new TerminalOutput(() => noop, {
    now: () => now,
    report: createTerminalOutputReporter((event) => diagnostics.recordRestore('opaque', event))
  });
  output.updateVisibility(false, noop);
  output.updateVisibility(true, noop);
  now = 12;
  output.updateVisibility(false, noop);
  output.close();
  const spans = events.filter((event) => event.kind === 'span');
  expect(spans).toHaveLength(4);
  expect(spans.slice(2)).toEqual([
    {kind: 'span', uid: 'opaque', token: 1, operation: 'restore', phase: 'finish', outcome: 'closed', elapsedMs: 12},
    {
      kind: 'span',
      uid: 'opaque',
      token: 1,
      operation: 'barrier-round-trip',
      phase: 'finish',
      outcome: 'closed',
      elapsedMs: 12
    }
  ]);
});

test('a rendered restore finishes each span once and plain closure starts no span', () => {
  let now = 0;
  let paint = noop;
  const events: RestoreDebugLog[] = [];
  const diagnostics = new RestoreDiagnostics({
    config: {debugEnabled: true},
    now: () => now,
    warn: noop,
    debug: (event) => events.push(event)
  });
  const output = new TerminalOutput(() => noop, {
    now: () => now,
    report: createTerminalOutputReporter((event) => diagnostics.recordRestore('opaque', event))
  });
  // SAFETY: The presentation adapter only accesses opacity on this DOM fixture.
  const element = {style: {opacity: ''}} as HTMLElement;
  output.attach(
    {
      rows: 1,
      write(_data, done) {
        done();
      },
      refresh: noop,
      onRender(listener) {
        paint = listener;
        return {dispose: noop};
      }
    },
    element
  );
  output.updateVisibility(false, noop);
  output.updateVisibility(true, noop);
  now = 5;
  output.barrier(1, 0);
  now = 10;
  paint();
  output.close();
  paint();
  const spans = events.filter((event) => event.kind === 'span');
  expect(spans).toHaveLength(4);
  expect(spans.slice(2)).toMatchObject([
    {operation: 'barrier-round-trip', phase: 'finish', outcome: 'received', elapsedMs: 5},
    {operation: 'restore', phase: 'finish', outcome: 'revealed', elapsedMs: 10}
  ]);
  const untouched = new TerminalOutput(() => noop, {
    report: createTerminalOutputReporter((event) => diagnostics.recordRestore('plain', event))
  });
  untouched.close();
  expect(events.filter((event) => event.kind === 'span')).toHaveLength(4);
});

test('timeout suppression leaves the interval anchored at the last warning', () => {
  let now = 0;
  const times: number[] = [];
  const logger = new RestoreLogger({
    config: {debugEnabled: false},
    now: () => now,
    warn: () => times.push(now),
    debug: () => {}
  });
  for (now of [0, 1, 999, 1000]) {
    logger.record('opaque', {...timeout, sequence: 1, restoreCount: 1, revealCount: 0, timeoutCount: 1});
  }
  expect(times).toEqual([0, 1000]);
  expect(logger.suppressedTimeoutLogs).toBe(2);
});
