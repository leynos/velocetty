/** @file Bounded teardown for the Linux session owned by a local PTY. */
import {readdirSync, readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import type {IPty} from 'node-pty';

const gracefulStopMs = 400;
const forcedStopWaitMs = 1000;
const processPollMs = 20;

type ProcessId = {readonly value: number};

type PtySession = {
  readonly id: number;
};

type ProcessStat = {
  readonly pid: ProcessId;
  readonly contents: string;
};

type ProcessIdentity = {
  readonly pid: ProcessId;
  readonly state: string;
  readonly session: PtySession;
  readonly startTime: string;
};

type TrackedSession = {
  readonly leader: ProcessIdentity;
  readonly members: Map<number, ProcessIdentity>;
  readonly termSignalsSent: Set<string>;
};

/**
 * Retain the shell identity even after node-pty has reported its exit.
 * For example, await owner.stop() on disconnect to reap surviving children.
 */
export function ownPty(pty: Pick<IPty, 'pid'>) {
  if (process.platform !== 'linux') throw new Error('PTY session teardown requires Linux /proc process identities');
  const pid = {value: pty.pid};
  const initial = readProcessIdentity(pid);
  if (!initial) throw new Error('Missing PTY leader');
  // forkpty makes the child a session leader. Its initial stat may precede setsid.
  const leader = {...initial, session: {id: pid.value}};
  let stopping: Promise<void> | undefined;
  return {
    running: () => isCurrentProcess(leader),
    stop() {
      stopping ??= stopSession(leader);
      return stopping;
    }
  };
}

async function stopSession(leader: ProcessIdentity): Promise<void> {
  const session: TrackedSession = {leader, members: new Map(), termSignalsSent: new Set()};
  const graceDeadline = performance.now() + gracefulStopMs;
  do {
    const members = refreshSession(session);
    if (members.length === 0) return;
    signalNewMembers(session, members);
    await waitForNextProcessPoll();
  } while (performance.now() < graceDeadline);
  await stopForcefully(session);
}

async function stopForcefully(session: TrackedSession): Promise<void> {
  const deadline = performance.now() + forcedStopWaitMs;
  for (;;) {
    const survivors = refreshSession(session);
    if (survivors.length === 0) return;
    if (performance.now() >= deadline) {
      const pids = survivors.map((member) => member.pid.value);
      throw new Error(`PTY session did not stop after SIGKILL: ${pids.join(', ')}`);
    }
    signalMembers(survivors, 'SIGKILL', session.leader);
    await waitForNextProcessPoll();
  }
}

function waitForNextProcessPoll(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, processPollMs));
}

function leaderWasReused(leader: ProcessIdentity): boolean {
  const current = readProcessIdentity(leader.pid);
  return current !== undefined && current.startTime !== leader.startTime;
}

function refreshSession(session: TrackedSession): ProcessIdentity[] {
  // Linux retains the SID after shell exit. Check for leader PID reuse on
  // both sides of the /proc walk before accepting any newly forked workers.
  const {leader} = session;
  if (leaderWasReused(leader)) return [];
  const members = listSessionMembers(leader.session);
  if (leaderWasReused(leader)) return [];
  for (const identity of members) rememberMember(session.members, identity);
  session.members.set(leader.pid.value, leader);
  return activeMembers(session);
}

function rememberMember(members: Map<number, ProcessIdentity>, identity: ProcessIdentity): void {
  const previous = members.get(identity.pid.value);
  if (!previous || !sameIdentity(previous, identity)) members.set(identity.pid.value, identity);
}

function listSessionMembers(targetSession: PtySession): ProcessIdentity[] {
  return readdirSync('/proc', {withFileTypes: true}).flatMap((entry) => readSessionMember(entry, targetSession));
}

function readSessionMember(entry: import('node:fs').Dirent, targetSession: PtySession): ProcessIdentity[] {
  const pid = processIdFromEntry(entry);
  if (!pid) return [];
  const identity = readAccessibleProcessIdentity(pid);
  if (!identity) return [];
  if (!belongsToSession(identity, targetSession)) return [];
  return [identity];
}

function processIdFromEntry(entry: import('node:fs').Dirent): ProcessId | undefined {
  if (!entry.isDirectory()) return undefined;
  if (!/^\d+$/.test(entry.name)) return undefined;
  const value = Number(entry.name);
  if (!Number.isSafeInteger(value)) return undefined;
  return {value};
}

function belongsToSession(identity: ProcessIdentity, session: PtySession): boolean {
  // Losing the controlling terminal on shell exit does not change the SID.
  return identity.session.id === session.id;
}

function readAccessibleProcessIdentity(pid: ProcessId): ProcessIdentity | undefined {
  try {
    return readProcessIdentity(pid);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'EACCES' || code === 'EPERM') return undefined;
    throw error;
  }
}

function readProcessIdentity(pid: ProcessId): ProcessIdentity | undefined {
  const stat = readProcessStat(pid);
  return stat ? parseProcessIdentity({pid, contents: stat}) : undefined;
}

function readProcessStat(pid: ProcessId): string | undefined {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid.value}/stat`, 'utf8');
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ESRCH') return undefined;
    throw error;
  }
  return stat;
}

function parseProcessIdentity({pid, contents}: ProcessStat): ProcessIdentity | undefined {
  const commandEnd = contents.lastIndexOf(')');
  if (commandEnd === -1) return undefined;
  const fields = contents
    .slice(commandEnd + 2)
    .trim()
    .split(/\s+/);
  const state = fields[0];
  const sessionId = Number(fields[3]);
  const startTime = fields[19];
  if (!state || !startTime) return undefined;
  if (!Number.isSafeInteger(sessionId)) return undefined;
  return {pid, state, session: {id: sessionId}, startTime};
}

function signalNewMembers(session: TrackedSession, members: readonly ProcessIdentity[]): void {
  const pending = members.filter((member) => !session.termSignalsSent.has(identityKey(member)));
  signalMembers(pending, 'SIGTERM', session.leader);
  for (const member of pending) session.termSignalsSent.add(identityKey(member));
}

function signalMembers(members: readonly ProcessIdentity[], signal: NodeJS.Signals, leader: ProcessIdentity): void {
  const ordered = [...members].toSorted(
    (left, right) => Number(left.pid.value === leader.pid.value) - Number(right.pid.value === leader.pid.value)
  );
  for (const member of ordered) {
    if (!isCurrentProcess(member)) continue;
    try {
      process.kill(member.pid.value, signal);
    } catch (error) {
      if (errorCode(error) !== 'ESRCH') throw error;
    }
  }
}

function activeMembers(session: TrackedSession): ProcessIdentity[] {
  return [...session.members.values()].filter((member) => isCurrentProcess(member));
}

function isCurrentProcess(expected: ProcessIdentity): boolean {
  // Re-reading rejects identities recycled between polls; process.kill has no atomic pidfd guard here.
  const current = readProcessIdentity(expected.pid);
  return current !== undefined && current.state !== 'Z' && sameIdentity(expected, current);
}

function sameIdentity(left: ProcessIdentity, right: ProcessIdentity): boolean {
  return (
    left.pid.value === right.pid.value && left.session.id === right.session.id && left.startTime === right.startTime
  );
}

function identityKey(identity: ProcessIdentity): string {
  return `${identity.pid.value}:${identity.session.id}:${identity.startTime}`;
}

function errorCode(error: unknown): 'ENOENT' | 'ESRCH' | 'EACCES' | 'EPERM' | 'other' {
  if (!(error instanceof Error) || !('code' in error)) return 'other';
  switch (error.code) {
    case 'ENOENT':
    case 'ESRCH':
    case 'EACCES':
    case 'EPERM': {
      return error.code;
    }
    default: {
      return 'other';
    }
  }
}
