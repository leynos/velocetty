/** @file Keep connection details out of desktop launch diagnostics. */
import {expect, spyOn, test} from 'bun:test';
import {reportRecovery} from '../../app/utils/launch-diagnostics';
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
    reportRecovery('started');
    reportRecovery('succeeded');
    reportRecovery('failed', Object.assign(new Error('private'), {name: 'host.invalid'}));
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
