/** @file Keep connection details out of desktop launch diagnostics. */
import {expect, spyOn, test} from 'bun:test';
import {reportRecovery, readLaunchCounts} from '../../app/utils/launch-diagnostics';
import {inspectSshLaunch} from '../../app/utils/ssh-launch';

test('a rejected link supplies only a fixed reason', () => {
  for (const [reason, raw] of [
    ['length', 'x'.repeat(2049)],
    ['scheme', 'https://host.invalid'],
    ['credentials', 'ssh://name:private@host.invalid'],
    ['syntax', 'ssh://host.invalid/path'],
    ['port', 'ssh://host.invalid:0'],
    ['host', 'ssh://bad_host.invalid']
  ] as const) {
    expect(inspectSshLaunch({raw, shell: 'unused'})).toEqual({kind: 'rejected', reason});
  }
});

test('fallback events omit arbitrary exception names and messages', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const debug = spyOn(console, 'debug').mockImplementation(() => {});
  try {
    const before = readLaunchCounts();
    reportRecovery('started');
    reportRecovery('succeeded');
    reportRecovery('failed', Object.assign(new Error('private'), {name: 'host.invalid'}));
    const after = readLaunchCounts();
    for (const key of ['local-recovery-started', 'local-recovery-succeeded', 'local-recovery-failed'] as const) {
      expect(after[key]).toBe(before[key] + 1);
    }
    expect(debug.mock.calls).toEqual([
      ['[desktop-open]', {category: 'ssh-fallback', outcome: 'started'}],
      ['[desktop-open]', {category: 'ssh-fallback', outcome: 'succeeded'}]
    ]);
    expect(warn.mock.calls).toEqual([['[desktop-open]', {category: 'local-session-failed', kind: 'other'}]]);
  } finally {
    debug.mockRestore();
    warn.mockRestore();
  }
});

import {inspectSshAddress} from '../../app/utils/ssh-address';

test('accepted destinations have no executable or URL representation', () => {
  expect(inspectSshAddress('ssh://me@[::1]:2222')).toEqual({
    kind: 'destination',
    host: '::1',
    login: 'me',
    port: '2222'
  });
});
