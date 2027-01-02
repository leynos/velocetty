/** @file Node integration probe for two disposable loopback PTYs. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {WebSocket} from 'ws';
import {launch} from './launcher';
import {decode, encode, initialCredit} from './protocol';
import {inputWindow} from './input';
import {trace} from './trace';

const origin = 'http://127.0.0.1:4173';
const {bootstrap, stop} = await launch(origin);
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
const [a, b] = bootstrap;
type BarrierPredicate = (output: string) => boolean;

function isMissingProcess(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (!('code' in error)) return false;
  return error.code === 'ESRCH';
}

async function waitForBarrier(isReached: BarrierPredicate, readOutput: () => string) {
  for (let tick = 0; tick < 300; tick += 1) {
    if (isReached(readOutput())) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Missing fixture barrier');
}

function connect(grant: typeof a, source = origin) {
  return new WebSocket(grant.url, grant.protocol, {origin: source});
}
async function waitForExit(pid: number) {
  // Allow both the graceful interval and the forced shutdown deadline.
  for (let tick = 0; tick < 100; tick++) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (isMissingProcess(error)) return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Fixture shell ${pid} still running after disconnect`);
}
async function terminal(grant: typeof a) {
  const socket = connect(grant);
  const {session} = grant;
  let output = '';
  const decoder = new TextDecoder();
  let credit = true;
  let outstanding = 0;
  let exit: number | undefined;
  const writer = inputWindow((bytes) => socket.send(encode({type: 'input', session, bytes})));
  const release = () => {
    credit = true;
    if (outstanding === 0) return;
    socket.send(encode({type: 'credit', session, bytes: outstanding}));
    outstanding = 0;
  };
  const waitFor = (value: string) => {
    if (value === 'pid')
      return waitForBarrier(
        (current) => /PID=(\d+)!/.test(current),
        () => output
      );
    return waitForBarrier(
      (current) => current.includes(value),
      () => output
    );
  };
  socket.on('message', (bytes: Buffer) => {
    const message = decode(session, bytes);
    if (message.type === 'credit') return writer.acknowledge(message.bytes);
    if (message.type === 'exit') {
      exit = message.code;
      return;
    }
    if (message.type !== 'data') return;
    assert.equal(exit, undefined);
    outstanding += message.bytes.length;
    output += decoder.decode(message.bytes, {stream: true});
    if (credit) release();
  });
  await once(socket, 'open');
  socket.send(encode({type: 'open', session, size: {cols: 80, rows: 24}}));
  await waitFor('fixture> ');
  const input = (text: string) => writer.enqueue(new TextEncoder().encode(text));
  input('echo PID=$$!\n');
  await waitFor('pid');
  const pid = Number(/PID=(\d+)!/.exec(output)?.[1]);
  assert.ok(pid > 1);

  return {
    socket,
    pid,
    input,
    waitFor,
    release,
    text: () => output,
    status: () => exit,
    async waitForStall() {
      for (let tick = 0; tick < 300 && outstanding < initialCredit; tick++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(outstanding, initialCredit);
    },
    stall: () => {
      credit = false;
    },
    close: () => socket.send(encode({type: 'close', session})),
    resize: () => socket.send(encode({type: 'resize', session, size: {cols: 97, rows: 31}}))
  };
}
try {
  await assert.rejects(once(connect(a, 'http://127.0.0.1:4174'), 'open'));
  await assert.rejects(once(connect({...a, protocol: 'wrong'}), 'open'));
  const first = await terminal(a);
  const second = await terminal(b);
  await assert.rejects(once(connect(a), 'open'));
  first.stall();
  first.input("printf '%0131072d' 1; sleep 0.25; printf '%04096d' 2; exit 7\n");
  await first.waitForStall();
  second.resize();
  second.input(`stty size; ${trace.command}\n`);
  await second.waitFor('31 97');
  await second.waitFor(trace.raw);
  await waitForExit(first.pid);
  // Exceed node-pty's exit timeout while withholding the final output credit.
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(first.status(), undefined);
  const closed = once(first.socket, 'close');
  first.release();
  await closed;
  assert.equal(first.status(), 7);
  assert.ok(first.text().includes(`${'0'.repeat(131_071)}1${'0'.repeat(4095)}2`));
  // Exercise cumulative input beyond a single window without replaying bytes.
  for (const suffix of ['A', 'B']) {
    second.input(
      `stty raw -echo; printf 'READY\\055${suffix}'; head -c 65537 | wc -c; stty sane; printf 'END\\055${suffix}\\n'\n`
    );
    await second.waitFor(`READY-${suffix}`);
    second.input('x'.repeat(65_537));
    await second.waitFor(`END-${suffix}`);
    assert.ok(second.text().includes(`READY-${suffix}65537`));
  }
  second.socket.terminate();
  await Promise.all([first, second].map(({pid}) => waitForExit(pid)));
  console.log('Two PTYs, origin, single-use admission, resize, split output, stalled peer and exit passed');
} finally {
  await stop();
}

// Exercise the control frames on the stalled pane itself.
const controls = await launch(origin);
try {
  const pane = await terminal(controls.bootstrap[0]);
  pane.stall();
  pane.input("printf '%0262147d' 1\n");
  await pane.waitForStall();
  pane.resize();
  await waitForBarrier(() => {
    const result = spawnSync('/usr/bin/stty', ['-F', `/proc/${pane.pid}/fd/0`, 'size'], {encoding: 'utf8'});
    return result.stdout.trim() === '31 97';
  }, pane.text);
  const closed = once(pane.socket, 'close');
  pane.close();
  await closed;
  await waitForExit(pane.pid);
} finally {
  await controls.stop();
}

// Withhold credit beyond node-pty's close timer while an orphan keeps writing.
const survivor = await launch(origin);
try {
  const pane = await terminal(survivor.bootstrap[0]);
  const closed = once(pane.socket, 'close');
  pane.stall();
  pane.input("trap '' HUP; (sleep 0.05; printf '%0524288d' 3) & exit 9\n");
  await waitForExit(pane.pid);
  await pane.waitForStall();
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(pane.socket.readyState, WebSocket.OPEN, 'writer lost its PTY during backpressure');
  pane.release();
  await closed;
  assert.equal(pane.status(), 9);
  assert.ok(pane.text().includes(`${'0'.repeat(524_287)}3`));
} finally {
  await survivor.stop();
}
