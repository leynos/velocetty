/** @file PTY completion and fallback diagnostic outcomes. */
import {expect, test} from 'bun:test';

import {resolveSessionExit} from '../../../app/session-exit';
import {formatSessionExitMessage} from '../../../app/session-exit-message';

const defaultShell = '/bin/bash';
const defaults = {shell: defaultShell, shellArgs: ['--login']};

test('normal and long-running exits finish the session', () => {
  const options = {shell: defaultShell, shellArgs: []};
  expect(resolveSessionExit(0, 10, options, defaults)).toEqual({kind: 'finished'});
  expect(resolveSessionExit(1, 1000, options, defaults)).toEqual({kind: 'finished'});
});

test('fast default-shell failure retains the diagnostic tab', () => {
  const outcome = resolveSessionExit(1, 10, {shell: defaultShell, shellArgs: []}, defaults);
  expect(outcome).toEqual({kind: 'diagnostic', reason: 'no-fallback', exitCode: 1, runDuration: 10});
  if (outcome.kind === 'diagnostic') {
    expect(formatSessionExitMessage(outcome, {shell: defaultShell, shellArgs: []})).toContain('No fallback available');
  }
});

test('fast SSH connection failure never retries as a local shell', () => {
  const options = {kind: 'ssh' as const, shell: '/usr/bin/ssh', shellArgs: ['-p', '2222', 'alice@host']};
  const outcome = resolveSessionExit(255, 10, options, defaults);
  expect(outcome).toEqual({kind: 'diagnostic', reason: 'ssh-failed', exitCode: 255, runDuration: 10});
  if (outcome.kind === 'diagnostic') {
    expect(formatSessionExitMessage(outcome, options)).toContain('it was not replaced with a local shell');
  }
});

test('a clean fast SSH exit finishes without a failure diagnostic', () => {
  const options = {kind: 'ssh' as const, shell: '/usr/bin/ssh', shellArgs: ['-p', '2222', 'alice@host']};
  expect(resolveSessionExit(0, 10, options, defaults)).toEqual({kind: 'finished'});
});

test('a long-running SSH failure finishes without a startup diagnostic', () => {
  const options = {kind: 'ssh' as const, shell: '/usr/bin/ssh', shellArgs: ['-p', '2222', 'alice@host']};
  expect(resolveSessionExit(255, 1000, options, defaults)).toEqual({kind: 'finished'});
});

test('fast failure retries without shell arguments before changing the shell', () => {
  const customShell = '/missing-shell';
  const retryWithoutArguments = resolveSessionExit(2, 20, {shell: customShell, shellArgs: ['--login']}, defaults);
  expect(retryWithoutArguments.kind).toBe('fallback');
  if (retryWithoutArguments.kind === 'fallback') {
    expect(retryWithoutArguments.shell).toBe(customShell);
    expect(retryWithoutArguments.shellArgs).toEqual([]);
  }

  const message =
    retryWithoutArguments.kind === 'fallback'
      ? formatSessionExitMessage(retryWithoutArguments, {shell: customShell, shellArgs: ['--login']})
      : '';
  expect(message).toContain('exit code 2');

  const finalFallback = resolveSessionExit(2, 20, {shell: customShell, shellArgs: []}, defaults);
  expect(finalFallback.kind).toBe('fallback');
  if (finalFallback.kind === 'fallback') {
    expect(finalFallback.shell).toBe(defaultShell);
    expect(finalFallback.shellArgs).toEqual(['--login']);
  }
});
