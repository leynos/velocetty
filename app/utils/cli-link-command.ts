/** @file Render the same POSIX link invocation for sudo-prompt and the clipboard. */
import {quoteShellLiteral} from './shell-literal';

/** Example: cliLinkCommand('/A B/hyper', '/bin/hyper') keeps the space inside one argument. */
export function cliLinkCommand(source: string, destination: string): string {
  // sudo-prompt accepts a command string and always uses the system shell here.
  return `ln -sf ${quoteShellLiteral(source, '/bin/sh')} ${quoteShellLiteral(destination, '/bin/sh')}`;
}
