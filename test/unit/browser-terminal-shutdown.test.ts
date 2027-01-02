/** @file Exercise PTY session teardown in a disposable Linux process session. */
import {expect, test} from 'bun:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {ownPty} from '../browser-terminal/service/shutdown';

// The shell exits on EOF. Its child forks only after shutdown sends TERM.
// Bound all waits so even a broken shutdown cannot leave a persistent worker.
const lateWorker = `
trap '' HUP
(
  trap 'trap "" TERM; sleep 5 & echo "$!"; wait; exit' TERM
  echo ready
  sleep 5 & wait
) &
read -t 5 || :
`;

function processDisappeared(error: unknown): boolean {
  if (!(error instanceof Error) || !('code' in error)) return false;
  return error.code === 'ENOENT' || error.code === 'ESRCH';
}

function isLiveWorker(pid: number, sessionId: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return Number(fields[3]) === sessionId && fields[0] !== 'Z';
  } catch (error) {
    if (processDisappeared(error)) return false;
    throw error;
  }
}

test.skipIf(process.platform !== 'linux')(
  'shutdown reaps a worker forked after the session leader exits',
  async () => {
    const leader = spawn('/bin/bash', ['--noprofile', '--norc', '-c', lateWorker], {
      detached: true,
      env: {PATH: '/usr/bin:/bin'}
    });
    const exited = once(leader, 'exit');
    try {
      const [ready] = await once(leader.stdout, 'data');
      expect(String(ready).trim()).toBe('ready');
      if (!leader.pid) throw new Error('Missing disposable shell PID');
      const owner = ownPty({pid: leader.pid});
      expect(owner.running()).toBe(true);
      leader.stdin.end();
      await exited;
      expect(owner.running()).toBe(false);
      const spawned = once(leader.stdout, 'data');
      const stopped = owner.stop();
      const [worker] = await spawned;
      const pid = Number(String(worker).trim());
      expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
      expect(isLiveWorker(pid, leader.pid)).toBe(true);
      await stopped;
      expect(isLiveWorker(pid, leader.pid)).toBe(false);
    } finally {
      leader.stdin.destroy();
      leader.stdout.destroy();
      leader.stderr.destroy();
    }
  },
  8000
);

test.skipIf(process.platform !== 'linux')(
  'immediate close owns only the captured leader before it enters its PTY session',
  async () => {
    const leader = spawn('/bin/sleep', ['5'], {stdio: 'ignore'});
    const unrelated = spawn('/bin/sleep', ['5'], {stdio: 'ignore'});
    const leaderExited = once(leader, 'exit');
    const unrelatedExited = once(unrelated, 'exit');
    try {
      if (!leader.pid || !unrelated.pid) throw new Error('Missing disposable process PID');
      const stat = readFileSync(`/proc/${leader.pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      expect(Number(fields[3])).not.toBe(leader.pid);
      const owner = ownPty({pid: leader.pid});
      expect(owner.running()).toBe(true);
      await owner.stop();
      await leaderExited;
      expect(leader.signalCode).toBe('SIGTERM');
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
    } finally {
      leader.kill('SIGKILL');
      unrelated.kill('SIGKILL');
      await Promise.all([leaderExited, unrelatedExited]);
    }
  },
  8000
);
