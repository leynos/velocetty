/** @file Bounded teardown for the Linux session owned by a local PTY. */
import {readdirSync, readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import type {IPty} from 'node-pty';

const gracefulStopMs = 400;
const forcedStopWaitMs = 1000;
const processPollMs = 20;

type ProcessIdentity = {
  readonly pid: number;
  readonly state: string;
  readonly sessionId: number;
  readonly terminalDevice: number;
  readonly startTime: string;
};

type TrackedSession = {
  readonly leader: ProcessIdentity;
  readonly members: Map<number, ProcessIdentity>;
  readonly termSignalsSent: Set<string>;
};

const stops = new WeakMap<IPty, Promise<void>>();

/** Example: `await stopPty(pty)` waits for the owned shell and PTY session to exit.
 * Descendants that leave the PTY session are outside this local fixture's cleanup boundary.
 */
export function stopPty(pty: IPty): Promise<void> {
  const existingStop = stops.get(pty);
  if (existingStop) return existingStop;
  const stopping = stopSession(pty.pid);
  stops.set(pty, stopping);
  return stopping;
}

async function stopSession(pid: number): Promise<void> {
  if (process.platform !== 'linux') throw new Error('PTY session teardown requires Linux /proc process identities');
  const leader = readProcessIdentity(pid);
  if (!leader) return;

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
    await delay(processPollMs);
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
  const deadline = performance.now() + forcedStopWaitMs;
  if (await waitForSessionStop(session, deadline)) return;
  const survivors = activeMembers(session).map((member) => member.pid);
  throw new Error(`PTY session did not stop after SIGKILL: ${survivors.join(', ')}`);
}

async function waitForSessionStop(session: TrackedSession, deadline: number): Promise<boolean> {
  while (performance.now() < deadline && hasActiveMembers(session)) await delay(processPollMs);
  return !hasActiveMembers(session);
}

function hasActiveMembers(session: TrackedSession): boolean {
  return activeMembers(session).length > 0;
}

function captureSessionMembers(session: TrackedSession): void {
  for (const identity of listSessionMembers(session.leader.sessionId, session.leader.terminalDevice)) {
    rememberMember(session.members, identity);
  }
  session.members.set(session.leader.pid, session.leader);
}

function rememberMember(members: Map<number, ProcessIdentity>, identity: ProcessIdentity): void {
  const previous = members.get(identity.pid);
  if (!previous || !sameIdentity(previous, identity)) members.set(identity.pid, identity);
}

function listSessionMembers(sessionId: number, terminalDevice: number): ProcessIdentity[] {
  return readdirSync('/proc', {withFileTypes: true}).flatMap((entry) =>
    readSessionMember(entry, sessionId, terminalDevice)
  );
}

function readSessionMember(
  entry: import('node:fs').Dirent,
  sessionId: number,
  terminalDevice: number
): ProcessIdentity[] {
  if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) return [];
  const identity = readAccessibleProcessIdentity(Number(entry.name));
  if (!identity || identity.sessionId !== sessionId || identity.terminalDevice !== terminalDevice) return [];
  return [identity];
}

function readAccessibleProcessIdentity(pid: number): ProcessIdentity | undefined {
  try {
    return readProcessIdentity(pid);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'EACCES' || code === 'EPERM') return undefined;
    throw error;
  }
}

function readProcessIdentity(pid: number): ProcessIdentity | undefined {
  const stat = readProcessStat(pid);
  return stat ? parseProcessIdentity(pid, stat) : undefined;
}

function readProcessStat(pid: number): string | undefined {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ESRCH') return undefined;
    throw error;
  }
  return stat;
}

function parseProcessIdentity(pid: number, stat: string): ProcessIdentity | undefined {
  const commandEnd = stat.lastIndexOf(')');
  if (commandEnd === -1) return undefined;
  const fields = stat
    .slice(commandEnd + 2)
    .trim()
    .split(/\s+/);
  const state = fields[0];
  const sessionId = Number(fields[3]);
  const terminalDevice = Number(fields[4]);
  const startTime = fields[19];
  if (!state || !startTime) return undefined;
  if (!Number.isSafeInteger(sessionId) || !Number.isSafeInteger(terminalDevice)) return undefined;
  return {pid, state, sessionId, terminalDevice, startTime};
}

function signalNewMembers(session: TrackedSession, signal: NodeJS.Signals): void {
  const pending = activeMembers(session)
    .filter((member) => !session.termSignalsSent.has(identityKey(member)))
    .toSorted((left, right) => Number(left.pid === session.leader.pid) - Number(right.pid === session.leader.pid));
  signalMembers(pending, signal, session.leader);
  for (const member of pending) session.termSignalsSent.add(identityKey(member));
}

function signalMembers(members: readonly ProcessIdentity[], signal: NodeJS.Signals, leader: ProcessIdentity): void {
  const ordered = [...members].toSorted(
    (left, right) => Number(left.pid === leader.pid) - Number(right.pid === leader.pid)
  );
  for (const member of ordered) {
    if (!isCurrentProcess(member)) continue;
    try {
      process.kill(member.pid, signal);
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
    left.pid === right.pid &&
    left.sessionId === right.sessionId &&
    left.terminalDevice === right.terminalDevice &&
    left.startTime === right.startTime
  );
}

function identityKey(identity: ProcessIdentity): string {
  return `${identity.pid}:${identity.sessionId}:${identity.terminalDevice}:${identity.startTime}`;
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

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
