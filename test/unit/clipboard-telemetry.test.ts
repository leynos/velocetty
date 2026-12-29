/** @file Verify bounds and privacy of clipboard IPC diagnostics.
 * Check the spans and warnings from app/utils/clipboard-telemetry.ts.
 */
import {expect, test} from 'bun:test';
import {createClipboardSpan, createModeWarningSink} from '../../app/utils/clipboard-telemetry';

test('mode failures are counted independently and throttled', () => {
  const lines: unknown[][] = [];
  const warn = createModeWarningSink((...fields) => lines.push(fields));
  for (let index = 0; index < 101; index++) warn('session-unresolved');
  warn('profile-missing');
  expect(lines).toEqual([
    ['clipboard.getSessionOsc52Mode', 'session-unresolved', 1],
    ['clipboard.getSessionOsc52Mode', 'session-unresolved', 100],
    ['clipboard.getSessionOsc52Mode', 'profile-missing', 1]
  ]);
});

test('sampled spans omit returned data and error text', () => {
  let now = 0;
  const lines: unknown[][] = [];
  const span = createClipboardSpan(
    () => now,
    (...fields) => lines.push(fields)
  );
  for (let index = 0; index < 100; index++)
    expect(
      span('clipboard.readText', () => {
        now += 3;
        return 'private';
      })
    ).toBe('private');
  const failure = new TypeError('private');
  failure.name = 'sensitive';
  expect(() =>
    span('clipboard.writeText', () => {
      throw failure;
    })
  ).toThrow(failure);
  expect(lines).toEqual([
    ['Clipboard IPC', {operation: 'clipboard.readText', count: 1, elapsedMs: 3}],
    ['Clipboard IPC', {operation: 'clipboard.readText', count: 100, elapsedMs: 3}],
    ['Clipboard IPC', {operation: 'clipboard.writeText', count: 1, elapsedMs: 0, errorClassName: 'TypeError'}]
  ]);
});
