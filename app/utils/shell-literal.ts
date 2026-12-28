/**
 * @file Turn dropped paths into one literal argument for the destination shell.
 *
 * The data handler in app/ui/window.ts delegates escaped input to
 * submitDroppedPath. foregroundShell reads the Unix foreground process or
 * the configured Windows shell. quoteShellLiteral refuses control characters,
 * ambiguous cmd expansion and unrecognized shells. Diagnostics contain only
 * fixed categories and recognized shell names, never the input or error text.
 */
import {readFileSync, readlinkSync} from 'node:fs';
import path from 'node:path';
import type {MainEvents} from '@shared/types/common';

const posixShells = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash'];
export const unverifiedConpty = Symbol('unverified ConPTY foreground');
export type ShellTarget = string | typeof unverifiedConpty;
type Refusal = 'control-character' | 'cmd-expansion' | 'unsupported-shell' | 'missing-pty' | 'lookup-failed';
type Report = (reason: Refusal, shell: string) => void;

function logRefusal(reason: Refusal, shell: string) {
  console.warn('[Session] Refused dropped path', {reason, shell});
}

function shellName(shell: string | null): string {
  const name = path.win32
    .basename(shell ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '');
  return [...posixShells, 'cmd', 'powershell', 'pwsh'].includes(name) ? name : 'unknown';
}

/** Example: quoteShellLiteral("a'b", "pwsh") returns "'a''b'". */
export function quoteShellLiteral(value: string, shell: ShellTarget | null, report: Report = logRefusal): string {
  const name = shell === unverifiedConpty ? 'unknown' : shellName(shell);
  // Terminal line discipline acts on controls before the shell parses quotes.
  if (/\p{Cc}/u.test(value)) {
    report('control-character', name);
    return '';
  }
  if (shell === unverifiedConpty) return quoteForConpty(value, report);
  if (name === 'cmd') return quoteForCmd(value, report);
  if (name === 'powershell' || name === 'pwsh') {
    // PowerShell also treats typographic single quotes as delimiters.
    return `'${value.replaceAll(/['\u2018-\u201B]/g, '$&$&')}'`;
  }
  if (name === 'unknown') {
    report('unsupported-shell', name);
    return '';
  }
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Example: percent expansion inside quotes makes a cmd argument ambiguous. */
function quoteForCmd(value: string, report: Report): string {
  if (!/["!%]/.test(value)) return `"${value}"`;
  report('cmd-expansion', 'cmd');
  return '';
}

/** Example: a plain Windows path is literal in double quotes in cmd and PowerShell. */
function quoteForConpty(value: string, report: Report): string {
  // Permit ordinary paths and apostrophes, excluding expansion, escape and quote syntax.
  if (/^[\p{L}\p{M}\p{N} _.:/\\'‘’‚‛()-]+$/u.test(value) && !value.endsWith('\\')) return `"${value}"`;
  report('unsupported-shell', 'unknown');
  return '';
}

export type DropSession = {
  readonly shell: string | null;
  readonly pty: {readonly process: string; readonly pid?: number} | null;
  write(data: string): void;
};

/** Read the terminal foreground group without node-pty's launch-name fallback. */
function linuxForeground(pid: number | undefined): string {
  if (!pid || pid < 1) throw new Error('Missing PTY leader');
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  // The name may contain spaces and closing parentheses. Field 3 starts after the final one.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const group = Number(fields[5]);
  if (!Number.isSafeInteger(group) || group <= 0) throw new Error('No foreground group');
  return readlinkSync(`/proc/${group}/exe`);
}

/** Example: a nested PowerShell on Linux takes precedence over its Bash parent. */
export function foregroundShell(
  session: DropSession,
  platform = process.platform,
  report: Report = logRefusal
): ShellTarget | null {
  if (!session.pty) {
    report('missing-pty', 'unknown');
    return null;
  }
  if (platform === 'win32') return unverifiedConpty;
  try {
    return platform === 'linux' ? linuxForeground(session.pty.pid) : session.pty.process;
  } catch {
    report('lookup-failed', 'unknown');
    return null;
  }
}

/** Example: submitDroppedPath(session, "two words") writes a literal without a newline. */
export function submitDroppedPath(
  session: DropSession,
  value: string,
  platform = process.platform,
  report: Report = logRefusal
): boolean {
  const shell = foregroundShell(session, platform, report);
  if (shell === null) return false;
  const literal = quoteShellLiteral(value, shell, report);
  if (!literal) return false;
  session.write(literal);
  return true;
}

type SessionInputPorts = {
  sessions: ReadonlyMap<string, DropSession>;
  now: () => number;
  record: (uid: string, elapsed: number) => void;
  report?: Report;
  platform?: NodeJS.Platform;
};

/** Example: rpc.on('data', createSessionInputHandler(ports)) records latency only for writes. */
export function createSessionInputHandler({sessions, now, record, report, platform}: SessionInputPorts) {
  return ({uid, data, escaped, inputSentAtMs}: MainEvents['data']) => {
    if (!uid) return;
    const session = sessions.get(uid);
    if (!session) return;
    const writeTimestampMs = now();
    if (escaped) {
      if (!submitDroppedPath(session, data, platform, report)) return;
    } else {
      session.write(data);
    }
    if (inputSentAtMs !== undefined) record(uid, writeTimestampMs - inputSentAtMs);
  };
}
