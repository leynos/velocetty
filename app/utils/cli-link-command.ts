/** @file Share CLI link arguments across the native Linux retry and POSIX command text. */
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {quotePosixArgument} from './shell-quoting';

const runFile = promisify(execFile);
const linkArguments = (source: string, destination: string) => ['-sf', source, destination] as const;

/** Example: cliLinkCommand('/A B/hyper', '/bin/hyper') keeps the space inside one argument. */
export function cliLinkCommand(source: string, destination: string): string {
  const [flags, from, to] = linkArguments(source, destination);
  return `ln ${flags} ${quotePosixArgument(from)} ${quotePosixArgument(to)}`;
}

/**
 * Give polkit the executable and each argument directly. A command string
 * would pass through a second shell in the Linux sudo-prompt adapter.
 *
 * @example
 * await installLinuxLink('/opt/My App/hyper', '/usr/local/bin/hyper');
 */
export async function installLinuxLink(source: string, destination: string, helper = '/usr/bin/pkexec') {
  await runFile(helper, ['/usr/bin/ln', ...linkArguments(source, destination)]);
}
