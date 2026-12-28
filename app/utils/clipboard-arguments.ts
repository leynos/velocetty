/** @file Build a single paste from a file list for the destination session. */
import {quoteShellLiteral, type ShellTarget} from './shell-literal';

/** Example: quoteShellPaths(['a b', 'c'], 'pwsh') returns "'a b' 'c'". */
export const quoteShellPaths = (paths: readonly string[], shell: ShellTarget): string => {
  if (paths.some((file) => /[\p{Cc}\p{Zl}\p{Zp}]/u.test(file))) return '';
  const args = paths.map((file) => quoteShellLiteral(file, shell));
  // A partial list could change which files a user operates on.
  return args.includes('') ? '' : args.join(' ');
};
