/** @file Turn an SSH URL into arguments for a direct PTY launch.
 * inspectSshLaunch validates the address. startup.mts uses sshExecutable and buildLaunch to construct the
 * SshLaunch consumed by desktop-ssh-launch without invoking a shell.
 */
import path from 'node:path';

import {inspectSshAddress, type SshDestination} from './utils/ssh-address';

/** Example: inspectSshLaunch returns a fixed diagnostic category for an invalid link. */
export function inspectSshLaunch({raw, shell}: {raw: string; shell: string}) {
  const address = inspectSshAddress(raw);
  if (address.kind === 'rejected') return address;
  return buildLaunch(address, shell);
}

/** Example: buildLaunch(destination, '/usr/bin/ssh') translates a validated destination at the PTY boundary. */
export function buildLaunch({login, host, port}: SshDestination, shell: string) {
  const shellArgs: string[] = [];
  if (login) shellArgs.push('-l', login);
  if (port) shellArgs.push('-p', port);
  shellArgs.push(host);
  return {kind: 'ssh' as const, shell, shellArgs};
}

export type SshLaunch = Extract<ReturnType<typeof inspectSshLaunch>, {kind: 'ssh'}>;

/** Example: the Windows client lives under the supplied system root. */
export function sshExecutable(platform: string, env: Readonly<{SystemRoot?: string}>) {
  return platform === 'win32'
    ? path.win32.join(env.SystemRoot ?? 'C:/Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh';
}
