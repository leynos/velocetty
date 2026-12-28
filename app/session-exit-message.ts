/** @file Formats startup PTY fallback messages for the main process. */
import type {SessionExitOptions, SessionExitOutcome} from './session-exit';

/** Formats the diagnostic shown when a PTY exits during startup.
 *
 * @example
 * ```ts
 * const message = formatSessionExitMessage(outcome, {shell: '/bin/bash', shellArgs: []});
 * ```
 */
export const formatSessionExitMessage = (
  outcome: Exclude<SessionExitOutcome, {kind: 'finished'}>,
  options: SessionExitOptions
): string => {
  if (outcome.kind === 'diagnostic') {
    const message =
      outcome.reason === 'ssh-failed'
        ? 'SSH session failed during startup; it was not replaced with a local shell.'
        : 'No fallback available, please check the shell config.';
    return `
shell exited in ${outcome.runDuration} ms with exit code ${outcome.exitCode}
${message}
`;
  }
  return `
shell exited in ${outcome.runDuration} ms with exit code ${outcome.exitCode}
please check the shell config: ${JSON.stringify({shell: options.shell, shellArgs: options.shellArgs}, undefined, 2)}
using fallback shell config: ${JSON.stringify({shell: outcome.shell, shellArgs: outcome.shellArgs}, undefined, 2)}
`;
};
