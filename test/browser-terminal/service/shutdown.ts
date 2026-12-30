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

type ProcessDeadline = {readonly at: number};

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
export function ownPty(pty: IPty) {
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
  // Linux retains the SID while session members remain. Reject a recycled PID.
  const current = readProcessIdentity(leader.pid);
  if (current && current.startTime !== leader.startTime) return;
  const session = trackSession(leader);
  if (await stopGracefully(session)) return;
  await stopForcefully(session);
}

function trackSession(leader: ProcessIdentity): TrackedSession {
  const session = {leader, members: new Map<number, ProcessIdentity>(), termSignalsSent: new Set<string>()};
  captureSessionMembers(session);
  signalNewMembers(session, 'SIGTERM');
  return session;
}

async function stopGracefully(session: TrackedSession): Promise<boolean> {
  const deadline = performance.now() + gracefulStopMs;
  do {
    refreshSession(session);
    if (!hasActiveMembers(session)) return true;
    await waitForNextProcessPoll();
  } while (performance.now() < deadline);
  return !hasActiveMembers(session);
}

function refreshSession(session: TrackedSession): void {
  if (!isCurrentProcess(session.leader)) return;
  captureSessionMembers(session);
  signalNewMembers(session, 'SIGTERM');
}

async function stopForcefully(session: TrackedSession): Promise<void> {
  signalMembers(activeMembers(session), 'SIGKILL', session.leader);
  const deadline = {at: performance.now() + forcedStopWaitMs};
  if (await waitForSessionStop(session, deadline)) return;
  const survivors = activeMembers(session).map((member) => member.pid.value);
  throw new Error(`PTY session did not stop after SIGKILL: ${survivors.join(', ')}`);
}

async function waitForSessionStop(session: TrackedSession, deadline: ProcessDeadline): Promise<boolean> {
  while (performance.now() < deadline.at && hasActiveMembers(session)) await waitForNextProcessPoll();
  return !hasActiveMembers(session);
}

function waitForNextProcessPoll(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, processPollMs));
}

function hasActiveMembers(session: TrackedSession): boolean {
  return activeMembers(session).length > 0;
}

function captureSessionMembers(session: TrackedSession): void {
  for (const identity of listSessionMembers(session.leader.session)) {
    rememberMember(session.members, identity);
  }
  session.members.set(session.leader.pid.value, session.leader);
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

function signalNewMembers(session: TrackedSession, signal: NodeJS.Signals): void {
  const pending = activeMembers(session)
    .filter((member) => !session.termSignalsSent.has(identityKey(member)))
    .toSorted(
      (left, right) =>
        Number(left.pid.value === session.leader.pid.value) - Number(right.pid.value === session.leader.pid.value)
    );
  signalMembers(pending, signal, session.leader);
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
