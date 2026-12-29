/** @file Bound output and defer the exit frame until queued bytes have drained. */
import type {IPty} from 'node-pty';
import type {WebSocket} from 'ws';
import {encode, initialCredit, maxPayload} from './protocol';

type Sink = {
  socket: WebSocket;
  session: string;
  current: () => IPty | undefined;
  stop: () => Promise<void>;
};

/** Example: finish(7) waits for pending data before sending exit status 7. */
export function outputWindow({socket, session, current, stop}: Sink) {
  let available = initialCredit;
  let pending = Buffer.alloc(0);
  let exitCode: number | undefined;
  let closed = false;
  function drain() {
    while (available > 0 && pending.length > 0) {
      if (socket.bufferedAmount > initialCredit) return stop();
      const bytes = pending.subarray(0, Math.min(available, maxPayload));
      socket.send(encode({type: 'data', session, bytes}));
      available -= bytes.length;
      pending = pending.subarray(bytes.length);
    }
    if (!closed) updateFlow();
  }
  function updateFlow() {
    // Drain a final kernel-buffered tail even after credit runs out. Pausing
    // immediately loses those bytes when node-pty closes an exited shell.
    if (pending.length >= initialCredit) current()?.pause();
    else current()?.resume();
    if (exitCode !== undefined && pending.length === 0) {
      closed = true;
      socket.send(encode({type: 'exit', session, code: exitCode}));
      socket.close();
    }
  }
  function credit(bytes: number) {
    if (!bytes || bytes > initialCredit - available) return stop();
    available += bytes;
    return drain();
  }

  function append(chunk: unknown) {
    if (!Buffer.isBuffer(chunk)) return stop();
    if (pending.length + chunk.length > initialCredit) return stop();
    pending = Buffer.concat([pending, chunk]);
    return drain();
  }
  function finish(code: number) {
    exitCode = code;
    return drain();
  }
  return {append, finish, credit};
}
