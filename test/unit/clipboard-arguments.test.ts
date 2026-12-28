/**
 * @file Exercise the paste resolver in app/utils/clipboard-arguments.ts.
 *
 * Simulated sessions and clipboard reads expose refusal metadata and empty
 * results independently of Electron, real processes and the file system.
 */
import {expect, test} from 'bun:test';
import {resolveFileArguments} from '../../app/utils/clipboard-arguments';
import type {ClipboardSnapshot} from '../../app/utils/clipboard-paths';

function foreground(reason: string) {
  if (reason === 'lookup-failed') throw new Error('private');
  return reason === 'unsupported-shell' ? '/private/process' : 'cmd';
}

for (const reason of [
  'destroyed-window',
  'changed-session',
  'lookup-failed',
  'unsupported-shell',
  'read-failed',
  'control-character',
  'cmd-expansion'
] as const) {
  test(`returns only bounded metadata for ${reason}`, async () => {
    const session = {shell: 'bash', pty: {process: 'bash', pid: 42}, write: () => {}};
    let current = session;
    let live = true;
    const read = async (): Promise<ClipboardSnapshot> => {
      if (reason === 'read-failed') throw new Error('private');
      if (reason === 'destroyed-window') live = false;
      if (reason === 'changed-session') current = {...session};
      const suffix = reason === 'control-character' ? '\u2029' : '%';
      return {kind: 'paths', paths: [`private${suffix}`]};
    };
    const result = await resolveFileArguments(
      {
        read,
        isLive: () => live,
        sessionFor: () => current,
        platform: 'linux',
        foregroundExecutable: () => foreground(reason)
      },
      'private-id'
    );
    expect(result).toEqual({kind: 'refused', reason, shell: reason === 'cmd-expansion' ? 'cmd' : 'unknown'});
  });
}

test('a closed session cannot receive plain text from a pending clipboard read', async () => {
  const session = {shell: 'bash', pty: null, write: () => {}};
  let active = true;
  const result = await resolveFileArguments(
    {
      read: async () => {
        active = false;
        return {kind: 'no-file-list', text: 'private'};
      },
      sessionFor: () => (active ? session : undefined),
      isLive: () => true,
      platform: 'linux',
      foregroundExecutable: () => 'bash'
    },
    'private-id'
  );
  expect(result).toEqual({kind: 'refused', reason: 'changed-session', shell: 'unknown'});
});

test('distinguishes empty text from a refusal without renderer or logging effects', async () => {
  const session = {
    shell: 'bash',
    pty: null,
    write: () => {
      throw new Error('unexpected write');
    }
  };
  const ports = {
    sessionFor: () => session,
    isLive: () => true,
    platform: process.platform,
    foregroundExecutable: () => {
      throw new Error('unexpected lookup');
    }
  };
  const read = async (snapshot: ClipboardSnapshot) =>
    resolveFileArguments({...ports, read: async () => snapshot}, 'active');
  expect(await read({kind: 'no-file-list', text: ''})).toEqual({kind: 'text', text: ''});
  expect(await read({kind: 'no-file-list', text: null})).toEqual({kind: 'none'});
  expect(await read({kind: 'clipboard-changed'})).toEqual({
    kind: 'refused',
    reason: 'clipboard-changed',
    shell: 'unknown'
  });
});
