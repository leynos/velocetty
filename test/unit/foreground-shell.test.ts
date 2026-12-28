/** @file Exercise foreground discovery with procfs fixtures and no dependency on a live Linux PTY. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {lookupForeground} from '../../app/utils/foreground-shell';
import {foregroundGroup, linuxForeground} from '../../app/utils/linux-foreground';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const session = {shell: 'bash', pty: {process: 'bash', pid: 42}, write: () => {}};
const stat = (name: string, group: number) => `42 (${name}) S 1 42 42 136 ${group} 4194304`;

test('the foreground process group follows the final parenthesis even in a nested shell', () => {
  const foregroundExecutable = (pid: number) =>
    linuxForeground(pid, {
      readStat: (leader) => {
        expect(leader).toBe(42);
        return stat('shell ) 99', 84);
      },
      executable: (group) => `/proc/${group}/exe`
    });
  expect(lookupForeground(session, {platform: 'linux', foregroundExecutable})).toEqual({
    ok: true,
    shell: '/proc/84/exe'
  });
});

test('an unavailable foreground executable returns a typed failure without writing to the PTY', () => {
  const writes: string[] = [];
  const result = lookupForeground(
    {...session, write: (data) => writes.push(data)},
    {
      platform: 'linux',
      foregroundExecutable: () => {
        throw new Error('process disappeared');
      }
    }
  );
  expect(result).toEqual({ok: false, reason: 'lookup-failed'});
  expect(writes).toEqual([]);
});

test('a missing group or unreadable process record fails closed', () => {
  for (const readStat of [
    () => stat('shell', -1),
    () => stat('shell', 0),
    () => 'unreadable',
    () => {
      throw new Error('private details');
    }
  ]) {
    const foregroundExecutable = (pid: number) => linuxForeground(pid, {readStat, executable: () => '/bin/bash'});
    expect(lookupForeground(session, {platform: 'linux', foregroundExecutable})).toEqual({
      ok: false,
      reason: 'lookup-failed'
    });
  }
});

test('procfs names containing digits, spaces and parentheses do not change the selected group', () => {
  fc.assert(
    fc.property(fc.string(), fc.integer({min: 1, max: 4_194_304}), (name, group) => {
      expect(foregroundGroup(stat(`${name}) 42`, group))).toBe(group);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
