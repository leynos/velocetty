/** @file Quote a dropped path for the shell selected by the destination session. */
import path from 'node:path';

/** Example: quoteShellLiteral("a'b", "pwsh") returns "'a''b'". */
export const quoteShellLiteral = (value: string, shell: string | null): string => {
  const name = path.win32
    .basename(shell ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '');
  if (name === 'cmd') {
    // cmd expands variables even inside quotes. Decline ambiguous input.
    if (/["!]|%[^%]+%/.test(value)) return '';
    return `"${value}"`;
  }
  if (name === 'powershell' || name === 'pwsh') {
    // PowerShell also treats typographic single quotes as delimiters.
    return `'${value.replaceAll(/['\u2018-\u201B]/g, '$&$&')}'`;
  }
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
};
