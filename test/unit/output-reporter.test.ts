/** @file Tests privacy-safe per-terminal report enrichment. */
import {expect, test} from 'bun:test';
import {createTerminalOutputReporter, type EnrichedTerminalOutputReport} from '../../lib/utils/output-reporter';
import type {RestoreReportEvent} from '../../lib/utils/output-restore-barrier';

const restoreEvents: RestoreReportEvent[] = [
  {kind: 'requested', token: 1, received: 12, completed: 4},
  {kind: 'barrier', token: 1, target: 12, completed: 4, latencyMs: 8},
  {kind: 'revealed', token: 1, target: 12, completed: 12, latencyMs: 8},
  {kind: 'timeout', token: 2, target: undefined, completed: 12, latencyMs: 2000},
  {kind: 'closed', token: 2, target: undefined, completed: 12, latencyMs: 5}
];

test('adds ordered counters without adding terminal or session content', () => {
  const reports: EnrichedTerminalOutputReport[] = [];
  const reporter = createTerminalOutputReporter((event) => reports.push(event));
  restoreEvents.forEach((event) => reporter(event));

  expect(reports.map(({sequence}) => sequence)).toEqual([1, 2, 3, 4, 5]);
  expect(reports.map(({restoreCount}) => restoreCount)).toEqual([1, 1, 1, 1, 1]);
  expect(reports.map(({revealCount}) => revealCount)).toEqual([0, 0, 1, 1, 1]);
  expect(reports.map(({timeoutCount}) => timeoutCount)).toEqual([0, 0, 0, 1, 1]);
  for (const event of reports) {
    const keys = Object.keys(event);
    expect(keys).not.toContain('uid');
    expect(keys).not.toContain('data');
  }
});

test('keeps counters local to each reporter', () => {
  const reports: EnrichedTerminalOutputReport[] = [];
  const reporter = createTerminalOutputReporter((event) => reports.push(event));
  reporter({kind: 'barrier', token: 1, target: 0, completed: 0, latencyMs: 0});
  expect(reports[0]).toMatchObject({sequence: 1, restoreCount: 0, revealCount: 0, timeoutCount: 0});
});
