/** @file Locate an OS protocol activation without treating arbitrary command arguments as links.
 * desktop-opens uses sshArgument to read the activation URL from the final argument on Linux and Windows.
 */

/** Example: Windows passes the URL as the final argument, while macOS delivers open-url. */
export function sshArgument(platform: string, argv: readonly string[]): string | undefined {
  if (platform !== 'linux' && platform !== 'win32') return;
  const last = argv.at(-1);
  if (argv.length < 2) return;
  if (!last) return;
  return /^ssh:\/\//i.test(last) ? last : undefined;
}
