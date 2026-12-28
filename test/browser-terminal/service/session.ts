/** @file A bounded PTY session for the opt-in local fixture. No Electron dependency. */
import {createRequire} from 'node:module';
import path from 'node:path';
import type {WebSocket} from 'ws';
import type {IPty} from 'node-pty';
import type {TerminalSize} from '../../../lib/transport';
import {decode, encode, initialCredit, maxPayload} from './protocol';

const requireApp = createRequire(path.resolve('app/package.json'));
const native: typeof import('node-pty') = requireApp('node-pty');

function openShell(size: TerminalSize) {
  return native.spawn('/bin/bash', ['--noprofile', '--norc'], {
    ...size,
    encoding: null,
    name: 'xterm-256color',
    env: {TERM: 'xterm-256color', LANG: 'C.UTF-8', PATH: '/usr/bin:/bin', PS1: 'fixture> '}
  });
}

/** Example: one admitted socket gets one fresh shell only after its open frame. */
export function attachSession(socket: WebSocket, session: string) {
  let terminal: IPty | undefined;
  let available = initialCredit;
  let pending = Buffer.alloc(0);
  let remainingInput = initialCredit;
  let exitCode: number | undefined;
  function stop() {
    const child = terminal;
    terminal = undefined;
    child?.kill();
    child?.resume();
    socket.terminate();
  }
  function drain() {
    while (available > 0 && pending.length > 0) {
      if (socket.bufferedAmount > initialCredit) return stop();
      const bytes = pending.subarray(0, Math.min(available, maxPayload));
      socket.send(encode({type: 'data', session, bytes}));
      available -= bytes.length;
      pending = pending.subarray(bytes.length);
    }
    updateFlow();
  }
  function updateFlow() {
    if (pending.length > 0 || !available) terminal?.pause();
    else terminal?.resume();
    if (exitCode !== undefined && pending.length === 0) {
      socket.send(encode({type: 'exit', session, code: exitCode}));
      socket.close();
    }
  }
  function start(size: TerminalSize) {
    if (terminal || exitCode !== undefined) throw new Error('Duplicate open');
    terminal = openShell(size);
    terminal.onData((chunk) => {
      if (!terminal) return;
      if (!Buffer.isBuffer(chunk) || pending.length + chunk.length > initialCredit) return stop();
      pending = Buffer.concat([pending, chunk]);
      drain();
    });
    terminal.onExit((event) => {
      if (!terminal) return;
      terminal = undefined;
      exitCode = event.exitCode;
      drain();
    });
  }
  function input(bytes: Uint8Array) {
    remainingInput -= bytes.length;
    if (!terminal || remainingInput < 0) return stop();
    return terminal.write(Buffer.from(bytes));
  }
  function credit(bytes: number) {
    if (!bytes || bytes > initialCredit - available) return stop();
    available += bytes;
    return drain();
  }
  function dispatch(bytes: Buffer) {
    const message = decode(session, bytes);
    switch (message.type) {
      case 'open': {
        return start(message.size);
      }
      case 'close': {
        return stop();
      }
      case 'credit': {
        return credit(message.bytes);
      }
      case 'resize': {
        if (!terminal) return stop();
        return terminal.resize(message.size.cols, message.size.rows);
      }
      case 'input': {
        return input(message.bytes);
      }
      default: {
        return stop();
      }
    }
  }
  socket.on('error', stop);
  socket.once('close', stop);
  socket.on('message', (data, binary) => {
    if (!binary || !Buffer.isBuffer(data)) return stop();
    try {
      dispatch(data);
    } catch {
      stop();
    }
  });
  return stop;
}
