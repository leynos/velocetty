/** @file Quote literal arguments or return an empty string and an optional bounded refusal reason. */
import path from 'node:path';

const posixShells = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash'];
export const unverifiedConpty = Symbol('unverified ConPTY foreground');
export type ShellTarget = string | typeof unverifiedConpty;
type Refusal = 'control-character' | 'cmd-expansion' | 'unsupported-shell' | 'missing-pty' | 'lookup-failed';
export type Report = (reason: Refusal, shell: string) => void;

function shellName(shell: string | null): string {
  const name = path.win32
    .basename(shell ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '');
  return [...posixShells, 'cmd', 'powershell', 'pwsh'].includes(name) ? name : 'unknown';
}

/** Example: quoteShellLiteral("a'b", "pwsh") returns "'a''b'". */
export function quoteShellLiteral(value: string, shell: ShellTarget | null, report: Report = () => {}): string {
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
  // Bash collapses consecutive backslashes and treats a final one as an
  // escaped closing quote. ConPTY cannot rule out a nested Bash session.
  const ambiguous = value.includes(String.raw`\\`) || value.endsWith('\\');
  if (/^[\p{L}\p{M}\p{N} _.:/\\'‘’‚‛()-]+$/u.test(value) && !ambiguous) return `"${value}"`;
  report('unsupported-shell', 'unknown');
  return '';
}
