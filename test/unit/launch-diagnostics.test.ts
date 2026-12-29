/** @file Keep connection details out of desktop launch diagnostics.
 * The suite exercises launch-diagnostics, openssh-adapter and ssh-address.
 */
import {expect, test} from 'bun:test';
import {createLaunchDiagnostics} from '../../app/utils/launch-diagnostics';
import {inspectSshLaunch} from '../../app/openssh-adapter';

const quietRecoveryLog = {warn: () => {}, debug: () => {}};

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
  const warnings: unknown[][] = [];
  const debug: unknown[][] = [];
  const {recovery: reportRecovery, readLaunchCounts} = createLaunchDiagnostics(
    () => 0,
    () => {},
    {
      warn: (...args) => warnings.push(args),
      debug: (...args) => debug.push(args)
    }
  );
  const before = readLaunchCounts();
  reportRecovery('started');
  reportRecovery('succeeded');
  reportRecovery('failed', Object.assign(new Error('private'), {name: 'host.invalid'}));
  const after = readLaunchCounts();
  for (const key of ['local-recovery-started', 'local-recovery-succeeded', 'local-recovery-failed'] as const) {
    expect(after[key]).toBe(before[key] + 1);
  }
  expect(debug).toEqual([
    ['[desktop-open]', {category: 'ssh-fallback', outcome: 'started'}],
    ['[desktop-open]', {category: 'ssh-fallback', outcome: 'succeeded'}]
  ]);
  expect(warnings).toEqual([['[desktop-open]', {category: 'local-session-failed', kind: 'other'}]]);
});

test('readLaunchCounts returns an isolated snapshot without changing counters', () => {
  const diagnostics = createLaunchDiagnostics(
    () => 0,
    () => {},
    quietRecoveryLog
  );
  diagnostics.recordLaunchOutcome('ssh-accepted');

  const snapshot = diagnostics.readLaunchCounts();
  snapshot['ssh-accepted'] = 99;

  expect(diagnostics.readLaunchCounts()['ssh-accepted']).toBe(1);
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

test('durations use the supplied clock and publish isolated process snapshots', () => {
  let time = 100;
  const samples: unknown[] = [];
  const diagnostics = createLaunchDiagnostics(
    () => time,
    (sample, totals) => samples.push({sample, totals}),
    quietRecoveryLog
  );
  const initial = diagnostics.readLaunchCounts();
  diagnostics.measure('launch', () => {
    time += 8;
  });
  const failure = new Error('private');
  expect(() =>
    diagnostics.measure('recovery', () => {
      time += 5;
      throw failure;
    })
  ).toThrow(failure);
  diagnostics.startupExit(13);
  expect(samples).toEqual([
    {sample: {span: 'launch', elapsedMs: 8}, totals: initial},
    {sample: {span: 'recovery', elapsedMs: 5}, totals: initial},
    {sample: {span: 'startup-exit', elapsedMs: 13}, totals: {...initial, 'ssh-exit-during-startup': 1}}
  ]);
});
