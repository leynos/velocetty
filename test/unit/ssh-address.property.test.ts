/** @file Generate SSH addresses and verify bounded parsing and argv translation.
 * The suite exercises ssh-address and openssh-adapter.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {inspectSshAddress} from '../../app/utils/ssh-address';
import {inspectSshLaunch} from '../../app/openssh-adapter';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

type RejectionReason = Extract<ReturnType<typeof inspectSshAddress>, {kind: 'rejected'}>['reason'];
const boundedRejections = {
  length: true,
  scheme: true,
  syntax: true,
  credentials: true,
  port: true,
  host: true
} satisfies Record<RejectionReason, true>;
const options = {numRuns: fastCheckRunCount()};
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const validLabel = fc.stringMatching(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/);
const validLogin = fc.stringMatching(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,15}$/);
const loginPrefix = fc.oneof(
  fc.constant(''),
  validLogin.map((login) => `${login}@`)
);
const portSuffix = fc.oneof(
  fc.constant(''),
  fc.integer({min: 1, max: 65_535}).map((port) => `:${port}`)
);
const dnsName = fc.array(validLabel, {minLength: 1, maxLength: 4}).map((labels) => labels.join('.'));
const ipv6Host = fc.ipV6().filter((host) => URL.parse(`ssh://[${host}]`) instanceof URL);

const validAddress = fc.oneof(
  fc
    .tuple(loginPrefix, dnsName, portSuffix, fc.boolean())
    .map(([login, host, port, trailingSlash]) => `ssh://${login}${host}${port}${trailingSlash ? '/' : ''}`),
  fc.tuple(loginPrefix, fc.ipV4(), portSuffix).map(([login, host, port]) => `ssh://${login}${host}${port}`),
  fc.tuple(loginPrefix, ipv6Host, portSuffix).map(([login, host, port]) => `ssh://${login}[${host}]${port}`)
);
const malformedAddress = fc.constantFrom(
  'ssh://user:secret@host.example',
  'ssh://host.example:0',
  'ssh://-host.example',
  'ssh://host..example',
  'ssh://host.example/path',
  'ssh://host.example?secret=private',
  'ssh://host.example#private',
  'ssh://bad host',
  'https://host.example'
);
const addressInput = fc.oneof(
  fc.string({maxLength: 4096}),
  validAddress,
  validAddress.map((raw) => `${raw}/private-path`),
  validAddress.map((raw) => `${raw}?private=value`),
  validAddress.map((raw) => `${raw}#private-fragment`),
  malformedAddress
);

function validDnsHost(host: string): boolean {
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  return name.length <= 253 && name.split('.').every((part) => label.test(part));
}

function validHost(host: string): boolean {
  if (!host.includes(':')) return validDnsHost(host);
  return URL.parse(`ssh://[${host}]`) instanceof URL;
}

test('accepted SSH destinations satisfy the address contract and rejections stay bounded', () => {
  fc.assert(
    fc.property(addressInput, (raw) => {
      const result = inspectSshAddress(raw);
      if (result.kind === 'rejected') {
        expect(Object.hasOwn(boundedRejections, result.reason)).toBe(true);
        return;
      }

      const parsed = URL.parse(raw);
      expect(parsed).toBeInstanceOf(URL);
      if (!(parsed instanceof URL)) return;
      expect(result.kind).toBe('destination');
      expect(parsed.password).toBe('');
      expect(result).not.toHaveProperty('password');
      expect(validHost(result.host)).toBe(true);
      expect(result.port).not.toBe('0');
      expect(raw.length).toBeLessThanOrEqual(2048);
    }),
    options
  );
});

test('addresses longer than 2048 characters always receive the length rejection', () => {
  fc.assert(
    fc.property(fc.string({minLength: 2049, maxLength: 4096}), (raw) => {
      expect(inspectSshAddress(raw)).toEqual({kind: 'rejected', reason: 'length'});
    }),
    options
  );
});

test('addresses without an SSH scheme always receive the scheme rejection', () => {
  const withoutSshScheme = fc.string({maxLength: 2048}).filter((raw) => !/^ssh:\/\//i.test(raw));
  fc.assert(
    fc.property(withoutSshScheme, (raw) => {
      expect(inspectSshAddress(raw)).toEqual({kind: 'rejected', reason: 'scheme'});
    }),
    options
  );
});

test('accepted addresses become separate SSH arguments and rejected addresses cannot launch', () => {
  const shell = '/synthetic/bin/ssh';
  fc.assert(
    fc.property(addressInput, (raw) => {
      const result = inspectSshAddress(raw);
      const launch = inspectSshLaunch({raw, shell});
      if (result.kind === 'rejected') {
        expect(launch).toMatchObject({kind: 'rejected', reason: result.reason});
        return;
      }
      if (launch.kind === 'rejected') throw new Error('A validated destination did not build a launch');

      const expected: string[] = [];
      if (result.login) expected.push('-l', result.login);
      if (result.port) expected.push('-p', result.port);
      expected.push(result.host);
      expect(launch).toEqual({kind: 'ssh', shell, shellArgs: expected});
    }),
    options
  );
});
