/**
 * @file Turn dropped paths into one literal argument for the destination shell.
 *
 * The data handler in app/ui/window.ts delegates escaped input to
 * submitDroppedPath. foregroundShell reads the Unix foreground process or
 * the configured Windows shell. quoteShellLiteral refuses control characters,
 * ambiguous cmd expansion and unrecognized shells. Diagnostics contain only
 * fixed categories and recognized shell names, never the input or error text.
 */
import path from 'node:path';
import type {MainEvents} from '@shared/types/common';

const posixShells = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash'];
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
export function quoteShellLiteral(value: string, shell: string | null, report: Report = logRefusal): string {
  const name = shellName(shell);
  // Terminal line discipline acts on controls before the shell parses quotes.
  if (/\p{Cc}/u.test(value)) {
    report('control-character', name);
    return '';
  }
  if (name === 'cmd' && /["!%]/.test(value)) {
    report('cmd-expansion', name);
    return '';
  }
  if (name === 'cmd') return `"${value}"`;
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

export type DropSession = {
  readonly shell: string | null;
  readonly pty: {readonly process: string} | null;
  write(data: string): void;
};

/**
 * ConPTY exposes the terminal name as "process". On Unix a nested shell
 * can own the foreground PTY even though a different shell was launched.
 * Example: foregroundShell(session, 'win32') uses the configured shell.
 */
export function foregroundShell(session: DropSession, platform = process.platform, report: Report = logRefusal) {
  if (!session.pty) {
    report('missing-pty', 'unknown');
    return null;
  }
  if (platform === 'win32') return session.shell;
  try {
    return session.pty.process;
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
  if (shell === null) {
    if (platform === 'win32' && session.pty) report('unsupported-shell', 'unknown');
    return false;
  }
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
