/** @file Verify literal SSH launch arguments without opening a connection.
 * The suite exercises notification-link and openssh-adapter.
 */
import {notificationLink} from '../../app/utils/notification-link';
import {expect, test} from 'bun:test';
import {inspectSshLaunch, sshExecutable} from '../../app/openssh-adapter';

const inspect = (raw: string) => inspectSshLaunch({raw, shell: sshExecutable('linux', {})});
function requireLaunch(raw: string) {
  const result = inspect(raw);
  if (result.kind === 'rejected') throw new Error(result.reason);
  return result;
}

test('SSH launches directly with separate connection fields', () => {
  const launch = requireLaunch('ssh://alice@example.org:2222/');
  expect(launch.shellArgs).toEqual(['-l', 'alice', '-p', '2222', 'example.org']);
  expect(launch.shell).toMatch(/[/\\]ssh(?:\.exe)?$/);
  expect(requireLaunch('ssh://[::1]').shellArgs).toEqual(['::1']);
  expect(requireLaunch('ssh://host').shellArgs).toEqual(['host']);
});

test('invalid connection fields cannot select a command or option', () => {
  for (const url of [
    'https://host',
    'ssh://-host',
    'ssh://-name@host',
    'ssh://name:pw@host',
    'ssh://host:0',
    'ssh://host:65536',
    'ssh://host/path',
    'ssh://host?arg',
    'ssh://host#fragment',
    'ssh://bad host',
    'ssh://host\n',
    'ssh://host:',
    'ssh://name%20here@host',
    'ssh://@host',
    'ssh://host;other'
  ]) {
    expect(inspect(url).kind).toBe('rejected');
  }
});

test('notification links remain web-only and optional', () => {
  for (const link of ['http://example.org/', 'https://example.org/']) expect(notificationLink.parse(link)).toBe(link);
  for (const link of [undefined, null, 'ssh://host', 'file:///tmp', 'relative'])
    expect(notificationLink.parse(link)).toBeNull();
});

test('selects the system client independently of the workstation running the test', () => {
  expect(sshExecutable('linux', {})).toBe('/usr/bin/ssh');
  expect(sshExecutable('darwin', {})).toBe('/usr/bin/ssh');
  expect(sshExecutable('win32', {SystemRoot: 'D:/Win'})).toBe(String.raw`D:\Win\System32\OpenSSH\ssh.exe`);
});

test('documented network literals preserve the login and port as separate arguments', () => {
  expect(requireLaunch('ssh://192.0.2.1').shellArgs).toEqual(['192.0.2.1']);
  expect(requireLaunch('ssh://[2001:db8::1]:2222').shellArgs).toEqual(['-p', '2222', '2001:db8::1']);
  expect(requireLaunch('ssh://alice@[2001:db8::1]:2222').shellArgs).toEqual([
    '-l',
    'alice',
    '-p',
    '2222',
    '2001:db8::1'
  ]);
});

test('DNS labels accept 63 characters and reject 64', () => {
  const acceptedLabel = 'a'.repeat(63);
  const rejectedLabel = 'a'.repeat(64);

  expect(inspectSshLaunch({raw: `ssh://${acceptedLabel}`, shell: '/usr/bin/ssh'})).toMatchObject({
    kind: 'ssh',
    shellArgs: [acceptedLabel]
  });
  expect(inspectSshLaunch({raw: `ssh://${rejectedLabel}`, shell: '/usr/bin/ssh'})).toEqual({
    kind: 'rejected',
    reason: 'host'
  });
});

test('DNS names accept 253 characters and reject longer names', () => {
  const atLimit = [63, 63, 63, 61].map((length) => 'a'.repeat(length)).join('.');
  const aboveLimit = [63, 63, 63, 62].map((length) => 'a'.repeat(length)).join('.');

  expect(atLimit).toHaveLength(253);
  expect(aboveLimit).toHaveLength(254);
  expect(inspectSshLaunch({raw: `ssh://${atLimit}`, shell: '/usr/bin/ssh'})).toMatchObject({kind: 'ssh'});
  expect(inspectSshLaunch({raw: `ssh://${aboveLimit}`, shell: '/usr/bin/ssh'})).toEqual({
    kind: 'rejected',
    reason: 'host'
  });
});
