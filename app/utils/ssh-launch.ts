/** @file Turn an SSH URL into arguments for a direct PTY launch. */
import path from 'node:path';

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function validHost(hostname: string): boolean {
  // URL.parse has already validated a bracketed IPv6 address.
  if (hostname.startsWith('[')) return true;
  const name = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  if (name.length > 253) return false;
  return name.split('.').every((part) => label.test(part));
}

function parseAddress(raw: string) {
  if (!/^ssh:\/\/[^/?#%\s\\\p{Cc}]+\/?$/iu.test(raw)) return;
  if (/:(?:@|\/?$)/.test(raw)) return;
  const url = URL.parse(raw);
  if (!url || url.password) return;
  if (raw.includes('@') && !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(url.username)) return;
  if (url.port === '0') return;
  return url;
}

/** Example: sshLaunch('ssh://me@host:22','/usr/bin/ssh') supplies separate login, port and host arguments. */
export function sshLaunch(raw: string, shell: string) {
  if (raw.length > 2048) return;
  const address = parseAddress(raw);
  if (!address || !validHost(address.hostname)) return;
  const {username, hostname, port} = address;
  const ipv6 = hostname.startsWith('[');
  const shellArgs: string[] = [];
  if (username) shellArgs.push('-l', username);
  if (port) shellArgs.push('-p', port);
  shellArgs.push(ipv6 ? hostname.slice(1, -1) : hostname);
  return {kind: 'ssh' as const, shell, shellArgs};
}

export type SshLaunch = NonNullable<ReturnType<typeof sshLaunch>>;

/** Example: the Windows client lives under the supplied system root. */
export function sshExecutable(platform: string, env: Readonly<{SystemRoot?: string}>) {
  return platform === 'win32'
    ? path.win32.join(env.SystemRoot ?? 'C:/Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh';
}
