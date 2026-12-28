/** @file Quote a dropped path for the shell selected by the destination session. */
import path from 'node:path';

/** Example: quoteShellLiteral("a'b", "pwsh") returns "'a''b'". */
export const quoteShellLiteral = (value: string, shell: string | null): string => {
  // Terminal line discipline acts on controls before the shell parses quotes.
  if (/\p{Cc}/u.test(value)) return '';
  const name = path.win32
    .basename(shell ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '');
  if (name === 'cmd' && /["!%]/.test(value)) return '';
  if (name === 'cmd') return `"${value}"`;
  if (name === 'powershell' || name === 'pwsh') {
    // PowerShell also treats typographic single quotes as delimiters.
    return `'${value.replaceAll(/['\u2018-\u201B]/g, '$&$&')}'`;
  }
  if (!['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash'].includes(name)) return '';
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
};

type DropSession = {
  readonly shell: string | null;
  readonly pty: {readonly process: string} | null;
  write(data: string): void;
};

// ConPTY exposes the terminal name as "process". On Unix the foreground
// process can differ from the launched shell after entering a nested shell.
function foregroundShell(session: DropSession, platform: NodeJS.Platform) {
  if (!session.pty) return null;
  if (platform === 'win32') return session.shell;
  try {
    return session.pty.process;
  } catch {
    // The foreground process may disappear between the drop and the query.
    return null;
  }
}

/** Example: submitDroppedPath(session, "two words") writes a literal without a newline. */
export function submitDroppedPath(session: DropSession, value: string, platform = process.platform): boolean {
  const literal = quoteShellLiteral(value, foregroundShell(session, platform));
  if (!literal) return false;
  session.write(literal);
  return true;
}
