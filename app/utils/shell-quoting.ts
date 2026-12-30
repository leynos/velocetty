/**
 * @file Turn a shell target from foreground-shell.ts into a literal argument or a bounded refusal.
 *
 * session-input.ts uses literalResult so it can report refusals at the write boundary.
 */
import path from 'node:path';

const posixShells = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash'];
export const unverifiedForeground = Symbol('unverified PTY reader');
export type ShellTarget = string | typeof unverifiedForeground;
type Refusal =
  | 'uncertain-boundary'
  | 'control-character'
  | 'cmd-expansion'
  | 'unsupported-shell'
  | 'missing-pty'
  | 'lookup-failed';
export type Report = (reason: Refusal, shell: string) => void;

function shellName(shell: string | null): string {
  const name = path.win32
    .basename(shell ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '');
  return [...posixShells, 'cmd', 'powershell', 'pwsh'].includes(name) ? name : 'unknown';
}

/** Example: a macOS group led by an editor cannot accept even a restricted shell literal. */
export function isRecognizedShell(process: string): boolean {
  return shellName(process) !== 'unknown';
}

type LiteralResult = {kind: 'literal'; text: string} | {kind: 'refused'; reason: Refusal; shell: string};

/** Example: literalResult('a%', 'cmd') returns a cmd-expansion refusal without logging. */
export function literalResult(value: string, shell: ShellTarget | null): LiteralResult {
  const name = shell === unverifiedForeground ? 'unknown' : shellName(shell);
  // Terminal line discipline acts on controls before the shell parses quotes.
  if (/\p{Cc}/u.test(value)) {
    return {kind: 'refused', reason: 'control-character', shell: name};
  }
  if (shell === unverifiedForeground) return quoteForUnverifiedReader(value);
  if (name === 'cmd') return quoteForCmd(value);
  if (name === 'powershell' || name === 'pwsh') {
    // PowerShell also treats typographic single quotes as delimiters.
    return {kind: 'literal', text: `'${value.replaceAll(/['\u2018-\u201B]/g, '$&$&')}'`};
  }
  if (name === 'unknown') {
    return {kind: 'refused', reason: 'unsupported-shell', shell: name};
  }
  return {kind: 'literal', text: quotePosixArgument(value)};
}

/** Example: percent expansion inside quotes makes a cmd argument ambiguous. */
function quoteForCmd(value: string): LiteralResult {
  if (!/["!%]/.test(value)) return {kind: 'literal', text: `"${value}"`};
  return {kind: 'refused', reason: 'cmd-expansion', shell: 'cmd'};
}

/** Example: a plain Windows path is literal in double quotes in cmd and PowerShell. */
function quoteForUnverifiedReader(value: string): LiteralResult {
  // Bash collapses consecutive backslashes and treats a final one as an
  // escaped closing quote. A group leader cannot rule out a nested Bash reader.
  const ambiguous = value.includes(String.raw`\\`) || value.endsWith('\\');
  if (/^[\p{L}\p{M}\p{N} _.:/\\'‘’‚‛()-]+$/u.test(value) && !ambiguous) return {kind: 'literal', text: `"${value}"`};
  return {kind: 'refused', reason: 'unsupported-shell', shell: 'unknown'};
}

/**
 * Quote one argument for a POSIX command string without terminal input rules.
 * For example, quotePosixArgument('two words') returns "'two words'".
 */
export function quotePosixArgument(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
