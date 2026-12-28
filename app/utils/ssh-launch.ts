/** @file Turn an SSH URL into arguments for a direct PTY launch. */
import path from 'node:path';

import {inspectSshAddress} from './ssh-address';

/** Example: inspectSshLaunch returns a fixed diagnostic category for an invalid link. */
export function inspectSshLaunch({raw, shell}: {raw: string; shell: string}) {
  const address = inspectSshAddress(raw);
  if (!(address instanceof URL)) return address;
  return buildLaunch(address, shell);
}

function buildLaunch(address: URL, shell: string) {
  const {username, hostname, port} = address;
  const ipv6 = hostname.startsWith('[');
  const shellArgs: string[] = [];
  if (username) shellArgs.push('-l', username);
  if (port) shellArgs.push('-p', port);
  shellArgs.push(ipv6 ? hostname.slice(1, -1) : hostname);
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
