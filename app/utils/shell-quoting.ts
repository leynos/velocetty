/**
 * @file Turn a shell target from foreground-shell.ts into a literal argument or a bounded refusal.
 *
 * session-input.ts uses literalResult so it can report refusals at the write boundary.
 */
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

type LiteralResult = {kind: 'literal'; text: string} | {kind: 'refused'; reason: Refusal; shell: string};

/** Example: literalResult('a%', 'cmd') returns a cmd-expansion refusal without logging. */
export function literalResult(value: string, shell: ShellTarget | null): LiteralResult {
  const name = shell === unverifiedConpty ? 'unknown' : shellName(shell);
  // Terminal line discipline acts on controls before the shell parses quotes.
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
    return {kind: 'refused', reason: 'control-character', shell: name};
  }
  if (shell === unverifiedConpty) return quoteForConpty(value);
  if (name === 'cmd') return quoteForCmd(value);
  if (name === 'powershell' || name === 'pwsh') {
    // PowerShell also treats typographic single quotes as delimiters.
    return {kind: 'literal', text: `'${value.replaceAll(/['\u2018-\u201B]/g, '$&$&')}'`};
  }
  if (name === 'unknown') {
    return {kind: 'refused', reason: 'unsupported-shell', shell: name};
  }
  return {kind: 'literal', text: `'${value.replaceAll("'", String.raw`'\''`)}'`};
}

/** Example: percent expansion inside quotes makes a cmd argument ambiguous. */
function quoteForCmd(value: string): LiteralResult {
  if (!/["!%]/.test(value)) return {kind: 'literal', text: `"${value}"`};
  return {kind: 'refused', reason: 'cmd-expansion', shell: 'cmd'};
}

/** Example: a plain Windows path is literal in double quotes in cmd and PowerShell. */
function quoteForConpty(value: string): LiteralResult {
  // Bash collapses consecutive backslashes and treats a final one as an
  // escaped closing quote. ConPTY cannot rule out a nested Bash session.
  const ambiguous = value.includes(String.raw`\\`) || value.endsWith('\\');
  if (/^[\p{L}\p{M}\p{N} _.:/\\'‘’‚‛()-]+$/u.test(value) && !ambiguous) return {kind: 'literal', text: `"${value}"`};
  return {kind: 'refused', reason: 'unsupported-shell', shell: 'unknown'};
}

/** Example: PowerShell requires the call operator before a quoted executable. */
export function quoteExecutable(value: string, shell: ShellTarget): LiteralResult {
  if (shell === unverifiedConpty) return {kind: 'refused', reason: 'unsupported-shell', shell: 'unknown'};
  const literal = literalResult(value, shell);
  if (literal.kind === 'refused') return literal;
  const prefix = ['powershell', 'pwsh'].includes(shellName(shell)) ? '& ' : '';
  // Submit only the successfully quoted path. Sending a separate newline could submit a previous command.
  return {kind: 'literal', text: `${prefix + literal.text}\n`};
}
