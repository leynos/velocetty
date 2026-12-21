/** @file Selects recovery behaviour after a PTY exits. */
import defaultShell from 'default-shell';

import {getFallBackShellConfig} from './utils/shell-fallback';

export type SessionExitOptions = {shell: string; shellArgs: string[]};
export type SessionExitOutcome =
  | {kind: 'finished'}
  | {kind: 'diagnostic'; message: string}
  | {kind: 'fallback'; message: string; shell: string; shellArgs: string[]};

/** Resolves whether an exited PTY should finish or retry a fallback shell.
 *
 * @example
 * ```ts
 * const result = resolveSessionExit(0, 1000, {shell: '/bin/bash', shellArgs: []});
 * ```
 */
export const resolveSessionExit = (
  exitCode: number,
  runDuration: number,
  options: SessionExitOptions
): SessionExitOutcome => {
  if (exitCode <= 0 || runDuration >= 1000) return {kind: 'finished'};

  const fallback = getFallBackShellConfig(options.shell, options.shellArgs, defaultShell, ['--login']);
  if (!fallback) {
    return {
      kind: 'diagnostic',
      message: `
shell exited in ${runDuration} ms with exit code ${exitCode}
No fallback available, please check the shell config.
`
    };
  }

  return {
    kind: 'fallback',
    message: `
shell exited in ${runDuration} ms with exit code ${exitCode}
please check the shell config: ${JSON.stringify({shell: options.shell, shellArgs: options.shellArgs}, undefined, 2)}
using fallback shell config: ${JSON.stringify(fallback, undefined, 2)}
`,
    shell: fallback.shell,
    shellArgs: fallback.shellArgs
  };
};
