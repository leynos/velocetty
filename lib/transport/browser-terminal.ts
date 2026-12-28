/** @file Version one browser host port. Import types through lib/transport. */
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
