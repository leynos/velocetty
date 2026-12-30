/** @file Bounded echo host for the browser fixture. No shell or backend required. */
import type {BrowserTerminalHost, HostEvent, TerminalRequest} from '../../lib/transport';

import {checkSize} from './replay-size';

const encoder = new TextEncoder();
const windowBytes = 65_536;

type Generation = {available: number; delivering: boolean; pending: Set<() => void>};

// A nested close drains the remaining recipients before publishing exit.
// Remove each callback before invoking it so the nested drain cannot repeat it.
function drain(current: Generation) {
  try {
    for (const deliver of current.pending) {
      current.pending.delete(deliver);
      deliver();
    }
  } finally {
    current.pending.clear();
  }
}

/** Example: subscribe before opening session A to receive the numbered rows. */
export function replayHost(): BrowserTerminalHost {
  // Keep the source, credit ledger and event dispatch in one closure so each
  // synchronous request updates session state before its listeners run.
  const sessions = new Map<string, Generation>();
  const closing = new Set<string>();
  const listeners = new Set<(event: HostEvent) => void>();
  function activeSession(session: string) {
    const current = sessions.get(session);
    if (!current) throw new Error('Unknown session');
    return current;
  }
  function output(session: string, current: Generation, bytes: Uint8Array) {
    if (bytes.length === 0) return;
    if (bytes.length > current.available) throw new Error('Outside replay credit');
    // Nested sends can return before delivery. Snapshot at admission, then
    // isolate each recipient from mutations by earlier listeners.
    current.available -= bytes.length;
    for (const receive of listeners) {
      const frame = new Uint8Array(bytes);
      current.pending.add(() => {
        if (listeners.has(receive)) receive({type: 'data', session, bytes: frame});
      });
    }
    deliverPending(current);
  }
  function deliverPending(current: Generation) {
    if (current.delivering) return;
    current.delivering = true;
    try {
      drain(current);
    } finally {
      current.delivering = false;
    }
  }
  function open(session: string) {
    const reserved = closing.has(session) || sessions.has(session);
    if (reserved || sessions.size >= 2) throw new Error('Invalid replay session');
    const generation: Generation = {available: windowBytes, delivering: false, pending: new Set()};
    sessions.set(session, generation);
    try {
      const rows = Array.from({length: 80}, (_, i) => session + '-' + i);
      output(session, generation, encoder.encode(rows.join('\r\n')));
    } catch (error) {
      // A listener may have closed and reopened the same ID before throwing.
      if (sessions.get(session) === generation) sessions.delete(session);
      throw error;
    }
  }
  function credit(current: Generation, bytes: number) {
    const next = current.available + bytes;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('Invalid credit');
    if (next > windowBytes) throw new Error('Excess credit');
    current.available = next;
  }
  function finishOutput(session: string, current: Generation) {
    // A synchronous terminal write can still acknowledge its data here.
    try {
      drain(current);
    } finally {
      sessions.delete(session);
    }
  }
  function close(session: string) {
    if (closing.has(session)) return;
    const current = activeSession(session);
    closing.add(session);
    try {
      finishOutput(session, current);
      for (const receive of listeners) receive({type: 'exit', session, code: 0});
    } finally {
      closing.delete(session);
    }
  }
  function send(request: TerminalRequest) {
    const {session} = request;
    checkSize(request);
    if (request.type === 'open') return open(session);
    if (request.type === 'close') return close(session);
    const balance = activeSession(session);
    if (request.type === 'credit') return credit(balance, request.bytes);
    if (closing.has(session)) throw new Error('Unknown session');
    if (request.type === 'input') return output(session, balance, request.bytes);
    // A valid resize only affects the terminal's local row layout.
  }
  return {
    send,
    subscribe(receive) {
      listeners.add(receive);
      return () => listeners.delete(receive);
    }
  };
}
