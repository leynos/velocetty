/** @file Exercise clipboard resolution without Electron, real processes or file-system access. */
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
  test(`reports only bounded metadata for ${reason}`, async () => {
    const session = {shell: 'bash', pty: {process: 'bash', pid: 42}, write: () => {}};
    let current = session;
    let live = true;
    const reports: string[][] = [];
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
        foregroundExecutable: () => foreground(reason),
        report: (code, shell) => reports.push([code, shell])
      },
      'private-id'
    );
    expect(result).toEqual({kind: 'refused', reason});
    expect(reports).toEqual([[reason, reason === 'cmd-expansion' ? 'cmd' : 'unknown']]);
  });
}

test('a closed session cannot receive plain text from a pending clipboard read', async () => {
  const session = {shell: 'bash', pty: null, write: () => {}};
  let active = true;
  const reports: string[] = [];
  const result = await resolveFileArguments(
    {
      read: async () => {
        active = false;
        return {kind: 'no-file-list', text: 'private'};
      },
      sessionFor: () => (active ? session : undefined),
      isLive: () => true,
      platform: 'linux',
      foregroundExecutable: () => 'bash',
      report: (reason) => reports.push(reason)
    },
    'private-id'
  );
  expect(result).toEqual({kind: 'refused', reason: 'changed-session'});
  expect(reports).toEqual(['changed-session']);
});
