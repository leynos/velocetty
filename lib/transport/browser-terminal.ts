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

/** Example: host.send({type: 'close', session: 'left'}) releases that session. */
export interface BrowserTerminalHost {
  send(request: TerminalRequest): void;
  subscribe(receive: (event: HostEvent) => void): () => void;
}
