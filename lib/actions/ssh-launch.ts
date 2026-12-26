/** @file Turn an SSH URL into arguments for a direct PTY launch. */
import path from 'node:path';

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** Example: sshLaunch('ssh://me@host:22') supplies separate login, port and host arguments. */
export function sshLaunch(raw: string) {
  if (!/^ssh:\/\/[^/?#\s\\]+\/?$/i.test(raw) || /[\p{Cc}]/u.test(raw)) return;
  const url = URL.parse(raw);
  if (!url || url.password || raw.includes('%') || /:(?:@|\/?$)/.test(raw)) return;
  const {username, hostname, port} = url;
  if (raw.includes('@') && !/^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(username)) return;
  if (port && Number(port) < 1) return;
  // URL parsing has already validated a bracketed IPv6 address.
  const ipv6 = hostname.startsWith('[');
  if (!ipv6 && (hostname.length > 253 || !hostname.split('.').every((part) => label.test(part)))) return;
  const shellArgs: string[] = [];
  if (username) shellArgs.push('-l', username);
  if (port) shellArgs.push('-p', port);
  shellArgs.push(ipv6 ? hostname.slice(1, -1) : hostname);
  const shell =
    process.platform === 'win32'
      ? path.win32.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'OpenSSH', 'ssh.exe')
      : '/usr/bin/ssh';
  return {shell, shellArgs};
}
