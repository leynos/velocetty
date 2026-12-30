/** @file Parse the desktop address and supply a bounded rejection category for diagnostics.
 * inspectSshAddress supplies a validated SshDestination to the OpenSSH adapter and desktop activation queue.
 */
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function validHost(hostname: string): boolean {
  // URL.parse has already validated a bracketed IPv6 address.
  if (hostname.startsWith('[')) return true;
  const name = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  if (name.length > 253) return false;
  return name.split('.').every((part) => label.test(part));
}

type Rejection = 'length' | 'scheme' | 'syntax' | 'credentials' | 'port' | 'host';

function rejected(reason: Rejection) {
  return {kind: 'rejected' as const, reason};
}

function parseAddress(raw: string) {
  if (raw.length > 2048) return rejected('length');
  if (!/^ssh:\/\//i.test(raw)) return rejected('scheme');
  if (!/^ssh:\/\/[^/?#%\s\\\p{Cc}]+\/?$/iu.test(raw)) return rejected('syntax');
  if (/:(?:@|\/?$)/.test(raw)) return rejected('syntax');
  const address = URL.parse(raw);
  if (!address) return rejected('syntax');
  return address;
}

function acceptsLogin(hasLogin: boolean, address: URL) {
  if (address.password) return false;
  return !hasLogin || /^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(address.username);
}

export type SshDestination = Readonly<{kind: 'destination'; host: string; login: string; port: string}>;

/** Example: inspectSshAddress('ssh://host') returns the validated address. */
export function inspectSshAddress(raw: string) {
  const address = parseAddress(raw);
  if (!(address instanceof URL)) return address;
  if (!acceptsLogin(raw.includes('@'), address)) return rejected('credentials');
  if (address.port === '0') return rejected('port');
  if (!validHost(address.hostname)) return rejected('host');
  const {hostname, username: login, port} = address;
  const host = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  return {kind: 'destination', host, login, port} satisfies SshDestination;
}
