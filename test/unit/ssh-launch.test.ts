/** @file Verify literal SSH launch arguments without opening a connection. */
import {notificationLink} from '../../app/utils/notification-link';
import {expect, test} from 'bun:test';
import {sshLaunch} from '../../lib/actions/ssh-launch';

test('SSH launches directly with separate connection fields', () => {
  const launch = sshLaunch('ssh://alice@example.org:2222/');
  expect(launch?.shellArgs).toEqual(['-l', 'alice', '-p', '2222', 'example.org']);
  expect(launch?.shell).toMatch(/[/\\]ssh(?:\.exe)?$/);
  expect(sshLaunch('ssh://[::1]')?.shellArgs).toEqual(['::1']);
  expect(sshLaunch('ssh://host')?.shellArgs).toEqual(['host']);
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
    expect(sshLaunch(url)).toBeUndefined();
  }
});

test('notification links remain web-only and optional', () => {
  for (const link of ['http://example.org/', 'https://example.org/']) expect(notificationLink.parse(link)).toBe(link);
  for (const link of [undefined, null, 'ssh://host', 'file:///tmp', 'relative'])
    expect(notificationLink.parse(link)).toBeNull();
});
