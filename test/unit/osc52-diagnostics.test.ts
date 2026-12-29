/** @file Verify the fixed-size OSC 52 counters and bounded report cadence. */
import {expect, test} from 'bun:test';
import {createClipboardDiagnostics} from '../../lib/utils/osc52-diagnostics';

test('counts the five fixed outcomes and limits repeated diagnostic lines', () => {
  const lines: Array<{count: number; reason: string}> = [];
  const diagnostics = createClipboardDiagnostics((reason, count) => lines.push({count, reason}));

  diagnostics.report('granted');
  diagnostics.report('prompt-refused');
  diagnostics.report('prompt-refused');
  diagnostics.report('prompt-rate-limited');
  diagnostics.report('mode-denied');
  diagnostics.report('port-failure');

  expect(diagnostics.snapshot()).toEqual({
    granted: 1,
    refused: 2,
    'rate-limited': 1,
    'mode-denied': 1,
    'port-failure': 1
  });
  expect(lines).toEqual([
    {reason: 'prompt-refused', count: 1},
    {reason: 'prompt-rate-limited', count: 1},
    {reason: 'port-failure', count: 1}
  ]);
});

test('emits aggregate counts every hundred events without logging default denials per request', () => {
  const lines: Array<{count: number; reason: string}> = [];
  const diagnostics = createClipboardDiagnostics((reason, count) => lines.push({count, reason}));

  for (let index = 0; index < 100; index++) diagnostics.report('mode-denied');
  for (let index = 0; index < 100; index++) diagnostics.report('prompt-refused');
  for (let index = 0; index < 100; index++) diagnostics.report('granted');

  expect(lines).toEqual([
    {reason: 'mode-denied', count: 100},
    {reason: 'prompt-refused', count: 1},
    {reason: 'prompt-refused', count: 100},
    {reason: 'granted', count: 100}
  ]);
  expect(Object.keys(diagnostics.snapshot()).toSorted()).toEqual(
    ['granted', 'mode-denied', 'port-failure', 'rate-limited', 'refused'].toSorted()
  );
});
