/**
 * @file Resolve the foreground ShellTarget consumed by shell-quoting.ts.
 *
 * session-input.ts queries the live PTY because a nested process can supersede
 * the launch shell. A failed lookup returns a reason without writing or logging.
 */
import {isRecognizedShell, unverifiedForeground, type ShellTarget} from './shell-quoting';

export type DropSession = {
  readonly shell: string | null;
  readonly pty: {readonly process: string; readonly pid?: number} | null;
  write(data: string): void;
};

export type ForegroundPorts = {
  platform: NodeJS.Platform;
  foregroundExecutable: (pid: number) => string;
};

type Foreground =
  | {ok: true; shell: ShellTarget}
  | {ok: false; reason: 'missing-pty' | 'lookup-failed' | 'unsupported-shell'};

function reportedForeground(platform: NodeJS.Platform, process: string): Foreground {
  if (platform !== 'darwin') return {ok: true, shell: process};
  // macOS reports the group leader, which can differ from the process reading input.
  if (!isRecognizedShell(process)) return {ok: false, reason: 'unsupported-shell'};
  return {ok: true, shell: unverifiedForeground};
}

/** Example: lookupForeground(session, ports) can find nested PowerShell under a Bash leader. */
export function lookupForeground({pty}: DropSession, ports: ForegroundPorts): Foreground {
  if (!pty) return {ok: false, reason: 'missing-pty'};
  if (ports.platform === 'win32') return {ok: true, shell: unverifiedForeground};
  try {
    if (ports.platform !== 'linux') return reportedForeground(ports.platform, pty.process);
    const pid = pty.pid ?? 0;
    if (!Number.isSafeInteger(pid) || pid < 1) return {ok: false, reason: 'lookup-failed'};
    return {ok: true, shell: ports.foregroundExecutable(pid)};
  } catch {
    return {ok: false, reason: 'lookup-failed'};
  }
}
