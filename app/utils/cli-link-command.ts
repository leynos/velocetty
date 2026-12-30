/** @file Share CLI link arguments across the native retries and POSIX command text. */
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
 * would pass through a second shell in some elevation adapters.
 *
 * @example
 * await installLinuxLink('/opt/My App/hyper', '/usr/local/bin/hyper');
 */
export async function installLinuxLink(source: string, destination: string, helper = '/usr/bin/pkexec') {
  await runFile(helper, ['/usr/bin/ln', ...linkArguments(source, destination)]);
}

// Keep the script constant. Only AppleScript handles the transition from
// literal process arguments to the shell used by the system authorizer.
const macLinkScript = `on run argv
  set sourcePath to quoted form of (item 1 of argv)
  set destinationPath to quoted form of (item 2 of argv)
  do shell script ("/bin/ln -sf " & sourcePath & " " & destinationPath) with administrator privileges
end run`;

/**
 * Keep the caller's working directory out of the authorization request.
 *
 * @example
 * await installMacLink('/Applications/My App/hyper', '/usr/local/bin/hyper');
 */
export async function installMacLink(source: string, destination: string, helper = '/usr/bin/osascript') {
  await runFile(helper, ['-e', macLinkScript, source, destination], {cwd: '/'});
}
