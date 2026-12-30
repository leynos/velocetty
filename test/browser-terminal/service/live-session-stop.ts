/** @file Verify launcher shutdown waits for an ignored-signal shell and child. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {fork} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {WebSocket} from 'ws';
import {launch} from './launcher';
import {decode, encode} from './protocol';

const origin = 'http://127.0.0.1:4173';
type Grant = Awaited<ReturnType<typeof launch>>['bootstrap'][number];

if (process.send) {
  await startLauncher(process.send.bind(process));
} else {
  await verifyShutdown(false);
  await verifyShutdown(true);
}

async function startLauncher(send: (grant: Grant) => void) {
  const {bootstrap, stop} = await launch(origin);
  process.once('SIGTERM', () => void stop());
  send(bootstrap[0]);
}

async function forkLauncher() {
  const launcher = fork(process.argv[1], [], {timeout: 15_000});
  const exited = once(launcher, 'exit');
  const grant = await new Promise<Grant>((resolve, reject) => {
    launcher.once('message', resolve);
    launcher.once('error', reject);
  });
  return {launcher, exited, grant};
}

async function verifyShutdown(exitShell: boolean) {
  const {launcher, exited, grant} = await forkLauncher();
  const {socket, waitFor, text, readPid} = observe(grant);
  try {
    await once(socket, 'open');
    socket.send(encode({type: 'open', session: grant.session, size: {cols: 80, rows: 24}}));
    await waitFor(() => text().includes('fixture> '));
    const command =
      `trap '' HUP TERM; printf 'SHELL=%s\\n' "$$"; ` +
      `/bin/sh -c 'trap "" HUP TERM; printf "CHILD=%s\\n" "$$"; exec sleep 60'`;
    function send(line: string) {
      socket.send(encode({type: 'input', session: grant.session, bytes: new TextEncoder().encode(line + '\n')}));
    }
    send(exitShell ? command + ' &' : command);
    await waitFor(() => /CHILD=\d+/.test(text()));

    const shellPid = readPid('SHELL');
    const childPid = readPid('CHILD');
    const shell = readProcess(shellPid);
    const child = readProcess(childPid);
    assert.ok(shell, 'The owned shell must still be alive before shutdown');
    assert.ok(child, 'The foreground child must still be alive before shutdown');
    assert.notEqual(shell.state, 'Z');
    assert.notEqual(child.state, 'Z');

    if (exitShell) {
      send('exit');
      await waitFor(() => !readProcess(shellPid));
    }
    const startedAt = performance.now();
    launcher.kill('SIGTERM');
    const [code, signal] = await exited;
    assert.equal(signal, null);
    assert.equal(code, 0);
    const elapsedMs = performance.now() - startedAt;
    if (!exitShell) assert.ok(elapsedMs >= 300, 'Ignored graceful signals must reach the bounded escalation');
    for (const [name, pid, identity] of [
      ['shell', shellPid, shell],
      ['foreground child', childPid, child]
    ] as const) {
      assertStopped(name, pid, identity.startTime);
    }
    console.log(`Launcher awaited PTY shell and foreground child shutdown (${Math.round(elapsedMs)} ms)`);
  } finally {
    if (!launcher.killed) launcher.kill('SIGTERM');
    await exited;
    if (socket.readyState < WebSocket.CLOSING) socket.terminate();
  }
}

function readProcess(pid: number): {state: string; startTime: string} | undefined {
  const stat = readProcessStat(pid);
  return stat ? parseProcessStat(pid, stat) : undefined;
}

function readProcessStat(pid: number): string | undefined {
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    if (isMissingProcessFile(error)) return undefined;
    throw error;
  }
  return stat;
}

function isMissingProcessFile(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (!('code' in error)) return false;
  return error.code === 'ENOENT';
}

function parseProcessStat(pid: number, stat: string): {state: string; startTime: string} | undefined {
  const commandEnd = stat.lastIndexOf(')');
  assert.notEqual(commandEnd, -1, `Malformed /proc/${pid}/stat`);
  const fields = stat
    .slice(commandEnd + 2)
    .trim()
    .split(/\s+/);
  const state = fields[0];
  const startTime = fields[19];
  assert.ok(state, `Missing state in /proc/${pid}/stat`);
  assert.ok(startTime, `Missing start time in /proc/${pid}/stat`);
  return {state, startTime};
}

function observe(grant: Grant) {
  const socket = new WebSocket(grant.url, grant.protocol, {origin});
  const decoder = new TextDecoder();
  let output = '';
  let socketError: Error | undefined;
  socket.on('error', (error) => {
    socketError = error;
  });
  socket.on('message', (data, isBinary) => {
    if (!isBinary || !Buffer.isBuffer(data)) return;
    const message = decode(grant.session, data);
    if (message.type !== 'data') return;
    output += decoder.decode(message.bytes, {stream: true});
    socket.send(encode({type: 'credit', session: grant.session, bytes: message.bytes.length}));
  });

  return {
    socket,
    text: () => output,
    waitFor: (predicate: () => boolean) => waitForMarker(predicate, () => socketError),
    readPid: (marker: string) => readPid(output, marker)
  };
}

async function waitForMarker(predicate: () => boolean, failure: () => Error | undefined): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const socketError = failure();
    if (socketError) throw socketError;
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Timed out waiting for the live PTY process markers');
}

function readPid(output: string, marker: string): number {
  const match = new RegExp(`${marker}=(\\d+)\\r?\\n`).exec(output);
  const pid = Number(match?.[1]);
  if (!Number.isSafeInteger(pid) || pid < 2) throw new Error(`Missing ${marker} marker`);
  return pid;
}

function assertStopped(name: string, pid: number, startTime: string) {
  const current = readProcess(pid);
  assert.ok(
    !current || current.startTime !== startTime || current.state === 'Z',
    `The ${name} process is still running after launcher shutdown`
  );
}
