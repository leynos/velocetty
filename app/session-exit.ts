/** @file Selects recovery behaviour after a PTY exits. */
import {getFallBackShellConfig} from './utils/shell-fallback';
import type {SessionKind} from './session-environment';

export type SessionExitOptions = {shell: string; shellArgs: string[]; kind?: SessionKind};
export type SessionExitOutcome =
  | {kind: 'finished'}
  | {kind: 'diagnostic'; reason: 'no-fallback' | 'ssh-failed'; exitCode: number; runDuration: number}
  | {
      kind: 'fallback';
      reason: 'retry-shell';
      exitCode: number;
      runDuration: number;
      shell: string;
      shellArgs: string[];
    };

/** Resolves whether an exited PTY should finish or retry a fallback shell.
 *
 * @example
 * ```ts
 * const defaults = {shell: '/bin/bash', shellArgs: ['--login']};
 * const result = resolveSessionExit(0, 1000, {shell: '/bin/bash', shellArgs: []}, defaults);
 * ```
 */
export const resolveSessionExit = (
  exitCode: number,
  runDuration: number,
  options: SessionExitOptions,
  defaults: SessionExitOptions
): SessionExitOutcome => {
  if (exitCode <= 0 || runDuration >= 1000) return {kind: 'finished'};
  if (options.kind === 'ssh') return {kind: 'diagnostic', reason: 'ssh-failed', exitCode, runDuration};

  const fallback = getFallBackShellConfig(options.shell, options.shellArgs, defaults.shell, defaults.shellArgs);
  if (!fallback) {
    return {kind: 'diagnostic', reason: 'no-fallback', exitCode, runDuration};
  }

  return {
    kind: 'fallback',
    reason: 'retry-shell',
    exitCode,
    runDuration,
    shell: fallback.shell,
    shellArgs: fallback.shellArgs
  };
};
