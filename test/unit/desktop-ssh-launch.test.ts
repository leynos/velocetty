/** @file Exercise the SSH activation port with an offline session factory.
 * The suite exercises desktop-ssh-launch and ssh-address.
 */
import {expect, test} from 'bun:test';
import {createDesktopSshLaunchPortFactory} from '../../app/desktop-ssh-launch';
import type {SshDestination} from '../../app/utils/ssh-address';

const destination: SshDestination = {kind: 'destination', host: 'host.invalid', login: 'alice', port: '2222'};

test('SSH activation decorates local options through the shared session factory', () => {
  const events: string[] = [];
  const startupExits: number[] = [];
  const baseOptions = {uid: 'local-uid', profile: 'default', shell: '/bin/sh', shellArgs: ['--login']};
  let startupListener: ((elapsedMs: number) => void) | undefined;
  const session = {
    once: (eventName: 'ssh startup exit', listener: (elapsedMs: number) => void) => {
      expect(eventName).toBe('ssh startup exit');
      startupListener = listener;
    }
  };
  let createdOptions: unknown;
  let attached: {session: typeof session; options: unknown} | undefined;
  const build = (request: SshDestination) => {
    expect(request).toBe(destination);
    return {kind: 'ssh' as const, shell: '/usr/bin/ssh', shellArgs: ['-l', 'alice', '-p', '2222', 'host.invalid']};
  };
  const launchPort = createDesktopSshLaunchPortFactory({
    build,
    startupExit: (elapsedMs) => startupExits.push(elapsedMs)
  })({
    createOptions: () => baseOptions,
    createSession: (options) => {
      events.push('create');
      createdOptions = options;
      return session;
    },
    attachSession: (created, options) => {
      events.push('attach');
      attached = {session: created, options};
    },
    failed: () => events.push('failed')
  });

  launchPort.launch(destination);
  startupListener?.(17);
  launchPort.failed();

  expect(events).toEqual(['create', 'attach', 'failed']);
  expect(createdOptions).toEqual({
    ...baseOptions,
    kind: 'ssh',
    shell: '/usr/bin/ssh',
    shellArgs: ['-l', 'alice', '-p', '2222', 'host.invalid']
  });
  expect(attached).toEqual({session, options: createdOptions});
  expect(startupExits).toEqual([17]);
});
