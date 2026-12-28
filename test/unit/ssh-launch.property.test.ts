/** @file Generate valid SSH connection fields and verify rejection and notification boundaries. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {sshLaunch} from '../../app/utils/ssh-launch';
import {notificationLink} from '../../app/utils/notification-link';

const field = fc.stringMatching(/^[a-z][a-z0-9]{0,18}$/);
const options = {numRuns: fastCheckRunCount()};

test('connection fields stay separate and a path invalidates the launch', () => {
  fc.assert(
    fc.property(field, field, fc.integer({min: 1, max: 65_535}), (login, host, port) => {
      const destination = host + '.example';
      const url = `ssh://${login}@${destination}:${port}`;
      expect(sshLaunch(url, '/usr/bin/ssh')).toEqual({
        kind: 'ssh',
        shell: '/usr/bin/ssh',
        shellArgs: ['-l', login, '-p', String(port), destination]
      });
      expect(sshLaunch(url + '/file', '/usr/bin/ssh')).toBeUndefined();
      expect(notificationLink.parse(url)).toBeNull();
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
