/**
 * @file Defines the browser-safe host contract for terminal sessions.
 *
 * Every request and event carries a session identifier. `open` and `resize`
 * carry dimensions; `input` carries bytes to the host; `credit` returns a
 * consumed output-byte allowance; `close` releases a session; and `exit`
 * carries the host's process code so a consumer can stop input and clean up.
 *
 * The offline fixture's `test/browser-terminal/replay.ts` implements this port,
 * `session.ts` manages a session surface, `entry.tsx` connects xterm to it, and
 * `test/unit/browser-terminal-host.test.ts` checks its contract. Import these
 * types through `lib/transport/index.ts` so browser code does not depend on a
 * host-specific adapter.
 */
export type TerminalSize = Readonly<{cols: number; rows: number}>;
export type HostEvent =
  | {type: 'data'; session: string; bytes: Uint8Array}
  | {type: 'exit'; session: string; code: number};
export type TerminalRequest =
  | {type: 'open' | 'resize'; session: string; size: TerminalSize}
  | {type: 'input'; session: string; bytes: Uint8Array}
  | {type: 'credit'; session: string; bytes: number}
  | {type: 'close'; session: string};

/**
 * Commands for the offline replay host. `send` returns `void`; a rejected
 * request throws `Error` with these messages:
 *
 * - `open`: `Invalid terminal size` for non-positive, fractional, non-finite
 *   or unsafe dimensions. `Invalid replay session` means the ID is open or
 *   closing, or both supported sessions are already open.
 * - `resize`: `Invalid terminal size` for invalid dimensions; `Unknown session`
 *   when the session is not open.
 * - `input`: `Unknown session` when the session is not open; `Outside replay
 *   credit` when the input bytes exceed its remaining output allowance.
 * - `credit`: `Unknown session`, `Invalid credit` for a non-positive or unsafe
 *   byte count, or `Excess credit` when the allowance would exceed 65,536.
 * - `close`: `Unknown session` when the session is not open, except during
 *   synchronous `exit` delivery for that ID. The host accepts the cleanup close
 *   without emitting another exit and releases the ID once delivery ends.
 *
 * Subscribe before `open`. The replay host activates the session and
 * synchronously sends its initial `data` event before `send(open)` returns. A
 * host that exits during open delivers any earlier data and then `exit` in
 * dispatch order, still within that call. A listener's input queues behind
 * the current data. A nested close drains pending data for that session
 * before exit, accepting credits and repeated closes during the drain.
 * Listener exceptions propagate from the current `send`. If initial delivery
 * fails, replay removes only the
 * generation opened by that request. A duplicate open leaves its owner intact.
 * `connectSession` handles `exit` by disabling input,
 * unsubscribing, then sending one `close` reentrantly.
 *
 * @example
 * host.send({type: 'close', session: 'left'}); // releases session "left"
 */
export interface BrowserTerminalHost {
  send(request: TerminalRequest): void;
  subscribe(receive: (event: HostEvent) => void): () => void;
}
