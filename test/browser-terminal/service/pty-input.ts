/**
 * @file Drain a bounded input queue to the Linux fixture's non-blocking PTY.
 * node-pty 1.1 exposes the Unix master fd but write() hides completion.
 * A synchronous non-blocking write keeps fd ownership within one event turn.
 */
import {writeSync} from 'node:fs';
import type {IPty} from 'node-pty';
import {initialCredit} from './protocol';

type PtyInputSource = IPty | Readonly<{fd?: unknown}>;
type PtyWrite = (fd: number, pending: Buffer) => number;

function hasMasterFd(pty: PtyInputSource): pty is PtyInputSource & Readonly<{fd: number}> {
  return 'fd' in pty && typeof pty.fd === 'number';
}

function isWouldBlock(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (!('code' in error)) return false;
  return error.code === 'EAGAIN';
}

function tryWrite(fd: number, pending: Buffer, write: PtyWrite) {
  try {
    return write(fd, pending);
  } catch (error) {
    if (isWouldBlock(error)) return 0;
    throw error;
  }
}

/** Example: enqueue each admitted frame and close before releasing the PTY. */
export function ptyInput(
  pty: PtyInputSource,
  acknowledge: (count: number) => void,
  stop: () => void,
  write: PtyWrite = (fd, pending) => writeSync(fd, pending)
) {
  if (process.platform !== 'linux' || !hasMasterFd(pty)) {
    throw new Error('Expected a Linux node-pty master');
  }
  const fd = pty.fd;
  let pending = Buffer.alloc(0);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pendingWouldOverflow = (incoming: number) => incoming > initialCredit - pending.length;

  function acknowledgeWrittenBytes(written: number) {
    if (written <= 0) return;
    pending = pending.subarray(written);
    acknowledge(written);
  }

  function schedulePendingDrain() {
    if (pending.length > 0) timer = setTimeout(drain, 5);
  }

  function drain() {
    timer = undefined;
    try {
      acknowledgeWrittenBytes(tryWrite(fd, pending, write));
      schedulePendingDrain();
    } catch {
      stop();
    }
  }
  return {
    enqueue(bytes: Uint8Array) {
      if (pendingWouldOverflow(bytes.length)) throw new Error('Input credit exhausted');
      pending = Buffer.concat([pending, bytes]);
      if (!timer) drain();
    },
    close() {
      clearTimeout(timer);
      pending = Buffer.alloc(0);
    }
  };
}
