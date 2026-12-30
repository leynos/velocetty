/** @file Bounded echo host for the browser fixture. No shell or backend required. */
import type {BrowserTerminalHost, HostEvent, TerminalRequest} from '../../lib/transport';

import {checkSize} from './replay-size';

const encoder = new TextEncoder();
const windowBytes = 65_536;

/** Example: subscribe before opening session A to receive the numbered rows. */
export function replayHost(): BrowserTerminalHost {
  // Keep the source, credit ledger and event dispatch in one closure so each
  // synchronous request updates session state before its listeners run.
  type Generation = {available: number};
  const sessions = new Map<string, Generation>();
  const closing = new Set<string>();
  const listeners = new Set<(event: HostEvent) => void>();
  function publish(event: HostEvent) {
    for (const receive of listeners) receive({...event});
  }
  function activeSession(session: string) {
    const current = sessions.get(session);
    if (!current) throw new Error('Unknown session');
    return current;
  }
  function output(session: string, current: Generation, bytes: Uint8Array) {
    if (bytes.length === 0) return;
    if (bytes.length > current.available) throw new Error('Outside replay credit');
    current.available -= bytes.length;
    publish({type: 'data', session, bytes});
  }
  function open(session: string) {
    const reserved = closing.has(session) || sessions.has(session);
    if (reserved || sessions.size >= 2) throw new Error('Invalid replay session');
    const generation = {available: windowBytes};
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
  function close(session: string) {
    if (closing.has(session)) return;
    if (!sessions.delete(session)) throw new Error('Unknown session');
    // A connected terminal acknowledges exit with a synchronous close.
    closing.add(session);
    try {
      publish({type: 'exit', session, code: 0});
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
    if (request.type === 'input') return output(session, balance, request.bytes);
    if (request.type === 'credit') return credit(balance, request.bytes);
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
