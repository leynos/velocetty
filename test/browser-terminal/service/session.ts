/** @file A bounded PTY session for the opt-in local fixture. No Electron dependency. */
import {loadPtySpawn} from '../../../app/pty-spawn';
import path from 'node:path';
import type {WebSocket} from 'ws';
import type {IPty} from 'node-pty';
import type {TerminalSize} from '../../../lib/transport';
import {ptyInput} from './pty-input';
import {ownPty} from './shutdown';
import {acknowledgeInput, outputWindow, watchTail} from './output';
import {decode} from './protocol';

const spawn = loadPtySpawn(path.resolve('app'));

function openShell(size: TerminalSize) {
  return spawn('/bin/bash', ['--noprofile', '--norc'], {
    ...size,
    encoding: null,
    name: 'xterm-256color',
    env: {TERM: 'xterm-256color', LANG: 'C.UTF-8', PATH: '/usr/bin:/bin', PS1: 'fixture> '}
  });
}

/** Example: one admitted socket gets one fresh shell only after its open frame. */
export function attachSession(socket: WebSocket, session: string) {
  let terminal: IPty | undefined;
  let owner: ReturnType<typeof ownPty> | undefined;
  let flow: ReturnType<typeof watchTail> | undefined;
  let writer: ReturnType<typeof ptyInput> | undefined;
  let stopped: Promise<void> | undefined;

  function stop() {
    if (stopped) return stopped;
    writer?.close();
    writer = undefined;
    flow?.dispose();
    flow = undefined;
    terminal = undefined;
    stopped = owner?.stop() ?? Promise.resolve();
    socket.terminate();
    return stopped;
  }
  const output = outputWindow({socket, session, current: () => flow, stop});
  function start(size: TerminalSize) {
    if (owner) throw new Error('Duplicate open');
    terminal = openShell(size);
    owner = ownPty(terminal);
    flow = watchTail(terminal, owner.running);
    writer = ptyInput(terminal, (count) => acknowledgeInput(socket, session, count), stop);
    terminal.onData((chunk) => {
      if (terminal) void output.append(chunk);
    });
    terminal.onExit((event) => {
      if (!terminal) return;
      writer?.close();
      writer = undefined;
      flow?.dispose();
      flow = undefined;
      terminal = undefined;
      void output.finish(event.exitCode);
    });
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
        return output.credit(message.bytes);
      }
      case 'resize': {
        if (!terminal) return stop();
        return terminal.resize(message.size.cols, message.size.rows);
      }
      case 'input': {
        if (!writer) return stop();
        return writer.enqueue(message.bytes);
      }
      default: {
        return stop();
      }
    }
  }
  socket.on('error', stop);
  socket.once('close', stop);
  socket.on('message', (data, binary) => {
    if (stopped) return;
    if (!binary || !Buffer.isBuffer(data)) return stop();
    try {
      return dispatch(data);
    } catch {
      return stop();
    }
  });
  return stop;
}
