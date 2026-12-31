/** @file Verify the fixed-size OSC 52 counters and bounded report cadence.
 * Drive createClipboardDiagnostics in osc52-diagnostics.ts with fake time.
 */
import {expect, test} from 'bun:test';
import {createClipboardDiagnostics, createClipboardDiagnosticLogger} from '../../lib/utils/osc52-diagnostics';

test('counts the policy outcomes and limits repeated diagnostic lines', () => {
  const lines: Array<{count: number; reason: string}> = [];
  const diagnostics = createClipboardDiagnostics((reason, count) => lines.push({count, reason}));

  diagnostics.report('granted');
  diagnostics.report('prompt-refused');
  diagnostics.report('prompt-refused');
  diagnostics.report('prompt-rate-limited');
  diagnostics.report('mode-denied');
  diagnostics.report('port-failure');

  expect(diagnostics.snapshot()).toMatchObject({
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
  expect(Object.keys(diagnostics.snapshot())).toHaveLength(18);
});

test('counts expired and failed prompts independently at first and hundredth occurrence', () => {
  const lines: Array<{count: number; reason: string}> = [];
  const diagnostics = createClipboardDiagnostics((reason, count) => lines.push({count, reason}));

  for (let index = 0; index < 100; index++) diagnostics.report('prompt-expired');
  for (let index = 0; index < 100; index++) diagnostics.report('prompt-failed');

  expect(diagnostics.snapshot()).toMatchObject({'prompt-expired': 100, 'prompt-failed': 100});
  expect(lines).toEqual([
    {reason: 'prompt-expired', count: 1},
    {reason: 'prompt-expired', count: 100},
    {reason: 'prompt-failed', count: 1},
    {reason: 'prompt-failed', count: 100}
  ]);
});

test('repeated protocol failures produce fixed counts and periodic renderer totals', () => {
  const lines: unknown[][] = [];
  const diagnostics = createClipboardDiagnosticLogger((...line) => lines.push(line));
  for (let i = 0; i < 200; i++) diagnostics.report('invalid-base64');
  expect(diagnostics.snapshot()['invalid-base64']).toBe(200);
  expect(lines).toEqual([
    ['OSC 52', 'invalid-base64', 1],
    ['OSC 52', 'invalid-base64', 100],
    ['OSC 52 totals', expect.objectContaining({'invalid-base64': 100})],
    ['OSC 52', 'invalid-base64', 200],
    ['OSC 52 totals', expect.objectContaining({'invalid-base64': 200})]
  ]);
});
