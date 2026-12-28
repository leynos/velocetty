/** @file Turn an SSH URL into arguments for a direct PTY launch. */
import path from 'node:path';

import {inspectSshAddress, type SshDestination} from './ssh-address';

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

/** Example: sshLaunch('ssh://me@host:22', '/usr/bin/ssh') supplies separate login, port and host arguments. */
export function sshLaunch(raw: string, shell: string) {
  const launch = inspectSshLaunch({raw, shell});
  return launch.kind === 'ssh' ? launch : undefined;
}

export type SshLaunch = NonNullable<ReturnType<typeof sshLaunch>>;

/** Example: the Windows client lives under the supplied system root. */
export function sshExecutable(platform: string, env: Readonly<{SystemRoot?: string}>) {
  return platform === 'win32'
    ? path.win32.join(env.SystemRoot ?? 'C:/Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh';
}
