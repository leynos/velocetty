/** @file Generate valid SSH connection fields and verify rejection and notification boundaries.
 * The suite exercises openssh-adapter and notification-link.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {inspectSshLaunch} from '../../app/openssh-adapter';
import {notificationLink} from '../../app/utils/notification-link';

const field = fc.stringMatching(/^[a-z][a-z0-9]{0,18}$/);
const options = {numRuns: fastCheckRunCount()};
const hostLabel = fc.stringMatching(/^[a-z][a-z0-9]{0,12}$/);
const login = fc.stringMatching(/^[a-z0-9_][a-z0-9_.-]{0,15}$/);
const loginPrefix = fc.oneof(
  fc.constant(''),
  login.map((value) => `${value}@`)
);
const portSuffix = fc.oneof(
  fc.constant(''),
  fc.integer({min: 1, max: 65_535}).map((value) => `:${value}`)
);
const ipv6Host = fc.ipV6().filter((host) => URL.parse(`ssh://[${host}]`) instanceof URL);
const validDnsSshAddress = fc
  .tuple(loginPrefix, hostLabel, hostLabel, portSuffix, fc.boolean())
  .map(
    ([prefix, first, second, port, trailingSlash]) =>
      `ssh://${prefix}${first}.${second}.example${port}${trailingSlash ? '/' : ''}`
  );
const validIpv6SshAddress = fc
  .tuple(loginPrefix, ipv6Host, portSuffix, fc.boolean())
  .map(([prefix, host, port, trailingSlash]) => `ssh://${prefix}[${host}]${port}${trailingSlash ? '/' : ''}`);
const validSshAddress = fc.oneof(validDnsSshAddress, validIpv6SshAddress);
const arbitrarySshInput = fc.oneof(
  fc.string({unit: 'binary', maxLength: 4096}),
  validSshAddress,
  validSshAddress.map((value) => `${value}/private-path`),
  validSshAddress.map((value) => `${value}?token=private`),
  validSshAddress.map((value) => `${value}#private-fragment`),
  validSshAddress.map((value) => value.replace('ssh://', 'ssh://user%2dname@')),
  hostLabel.map((value) => `ssh://-${value}.example`),
  login.map((value) => `ssh://-${value}@safe.example`),
  login.map((value) => `ssh://${value}:private@safe.example`)
);

test('connection fields stay separate and a path invalidates the launch', () => {
  fc.assert(
    fc.property(field, field, fc.integer({min: 1, max: 65_535}), (login, host, port) => {
      const destination = `${host}.example`;
      const url = `ssh://${login}@${destination}:${port}`;
      expect(inspectSshLaunch({raw: url, shell: '/usr/bin/ssh'})).toEqual({
        kind: 'ssh',
        shell: '/usr/bin/ssh',
        shellArgs: ['-l', login, '-p', String(port), destination]
      });
      expect(inspectSshLaunch({raw: `${url}/file`, shell: '/usr/bin/ssh'}).kind).toBe('rejected');
      expect(notificationLink.parse(url)).toBeNull();
    }),
    options
  );
});

test('any accepted arbitrary SSH input has a bounded, option-safe argument shape', () => {
  const shell = '/usr/bin/ssh';
  fc.assert(
    fc.property(arbitrarySshInput, (raw) => {
      const launch = inspectSshLaunch({raw, shell});
      if (launch.kind === 'rejected') return;

      const address = new URL(raw);
      const shellArgs = [...launch.shellArgs];
      let hostIndex = 0;
      if (address.username) {
        expect(shellArgs.slice(hostIndex, hostIndex + 2)).toEqual(['-l', address.username]);
        expect(address.username.startsWith('-')).toBe(false);
        hostIndex += 2;
      }
      if (address.port) {
        expect(shellArgs.slice(hostIndex, hostIndex + 2)).toEqual(['-p', address.port]);
        hostIndex += 2;
      }

      const expectedHost = address.hostname.startsWith('[') ? address.hostname.slice(1, -1) : address.hostname;
      const host = shellArgs[hostIndex];
      expect(launch).toMatchObject({kind: 'ssh', shell});
      expect(raw.length).toBeLessThanOrEqual(2048);
      expect(raw).not.toContain('%');
      expect(address.protocol).toBe('ssh:');
      expect(address.password).toBe('');
      expect(['', '/']).toContain(address.pathname);
      expect(address.search).toBe('');
      expect(address.hash).toBe('');
      expect(host).toBe(expectedHost);
      expect(host.startsWith('-')).toBe(false);
      expect(shellArgs).toHaveLength(hostIndex + 1);
    }),
    options
  );
});

test('only parsed web destinations survive notification validation', () => {
  const candidate = fc.oneof(fc.webUrl(), fc.string());
  fc.assert(
    fc.property(candidate, (value) => {
      const link = notificationLink.parse(value);
      if (link !== null) expect(['http:', 'https:']).toContain(new URL(link).protocol);
    }),
    options
  );
});

test('dotted IPv4 literals preserve all octets', () => {
  fc.assert(
    fc.property(fc.ipV4(), (address) => {
      const launch = inspectSshLaunch({raw: `ssh://${address}`, shell: '/usr/bin/ssh'});
      expect(launch).toMatchObject({kind: 'ssh', shellArgs: [address]});
    }),
    options
  );
});

test('bracketed IPv6 literals become unbracketed host arguments', () => {
  fc.assert(
    fc.property(ipv6Host, loginPrefix, portSuffix, (host, prefix, port) => {
      const raw = `ssh://${prefix}[${host}]${port}`;
      const address = URL.parse(raw);
      expect(address).toBeInstanceOf(URL);
      if (!(address instanceof URL)) return;
      const expectedArgs: string[] = [];
      if (address.username) expectedArgs.push('-l', address.username);
      if (address.port) expectedArgs.push('-p', address.port);

      const expectedHost = address.hostname.slice(1, -1);
      expectedArgs.push(expectedHost);

      const launch = inspectSshLaunch({raw, shell: '/usr/bin/ssh'});
      expect(launch).toMatchObject({kind: 'ssh', shellArgs: expectedArgs});
      expect(expectedHost).not.toContain('[');
      expect(expectedHost).not.toContain(']');
    }),
    options
  );
});
