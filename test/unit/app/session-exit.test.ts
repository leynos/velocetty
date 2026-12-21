/** @file PTY completion and fallback diagnostic outcomes. */
import {expect, test} from 'bun:test';
import {resolveSessionExit} from '../../../app/session-exit';

const recovery = resolveSessionExit(2, 20, {shell: '/missing-shell', shellArgs: []});
if (recovery.kind !== 'fallback') throw new Error('Expected fallback for a custom shell');
const defaultShell = recovery.shell;

test('normal and long-running exits finish the session', () => {
  const options = {shell: defaultShell, shellArgs: []};
  expect(resolveSessionExit(0, 10, options)).toEqual({kind: 'finished'});
  expect(resolveSessionExit(1, 1000, options)).toEqual({kind: 'finished'});
});

test('fast default-shell failure retains the diagnostic tab', () => {
  const outcome = resolveSessionExit(1, 10, {shell: defaultShell, shellArgs: []});
  expect(outcome.kind).toBe('diagnostic');
  if (outcome.kind === 'diagnostic') expect(outcome.message).toContain('No fallback available');
});

test('fast failure retries without shell arguments before changing the shell', () => {
  const outcome = resolveSessionExit(2, 20, {shell: '/missing-shell', shellArgs: ['--login']});
  expect(outcome.kind).toBe('fallback');
  if (outcome.kind === 'fallback') {
    expect(outcome.shell).toBe('/missing-shell');
    expect(outcome.shellArgs).toEqual([]);
    expect(outcome.message).toContain('exit code 2');
  }
  const finalFallback = resolveSessionExit(2, 20, {shell: '/missing-shell', shellArgs: []});
  expect(finalFallback.kind).toBe('fallback');
  if (finalFallback.kind === 'fallback') {
    expect(finalFallback.shell).toBe(defaultShell);
    expect(finalFallback.shellArgs).toEqual(['--login']);
  }
});
