/** @file Bounded echo host for the browser fixture. No shell or backend required. */
import type {BrowserTerminalHost, HostEvent, TerminalRequest} from '../../lib/transport';

import {checkSize} from './replay-size';

const encoder = new TextEncoder();
const windowBytes = 65_536;

/** Example: subscribe before opening session A to receive the numbered rows. */
export function replayHost(): BrowserTerminalHost {
  // Keep the source, credit ledger and event dispatch in one closure so each
  // synchronous request updates session state before its listeners run.
  const sessions = new Map<string, number>();
  const listeners = new Set<(event: HostEvent) => void>();
  function output(session: string, bytes: Uint8Array) {
    const available = sessions.get(session);
    if (bytes.length === 0) return;
    if (available === undefined || bytes.length > available) throw new Error('Outside replay credit');
    sessions.set(session, available - bytes.length);
    for (const receive of listeners) receive({type: 'data', session, bytes});
  }
  function open(session: string) {
    if (sessions.has(session) || sessions.size >= 2) throw new Error('Invalid replay session');
    sessions.set(session, windowBytes);
    const rows = Array.from({length: 80}, (_, i) => session + '-' + i);
    output(session, encoder.encode(rows.join('\r\n')));
  }
  function credit(session: string, balance: number, bytes: number) {
    const next = balance + bytes;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('Invalid credit');
    if (next > windowBytes) throw new Error('Excess credit');
    sessions.set(session, next);
  }
  function send(request: TerminalRequest) {
    const {session} = request;
    checkSize(request);
    if (request.type === 'open') return open(session);
    const balance = sessions.get(session);
    if (balance === undefined) throw new Error('Unknown session');
    if (request.type === 'input') return output(session, request.bytes);
    if (request.type === 'credit') return credit(session, balance, request.bytes);
    if (request.type === 'resize') return;
    sessions.delete(session);
    for (const receive of listeners) receive({type: 'exit', session, code: 0});
  }
  return {
    send,
    subscribe(receive) {
      listeners.add(receive);
      return () => listeners.delete(receive);
    }
  };
}
