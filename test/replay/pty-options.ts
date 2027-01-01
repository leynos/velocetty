/**
 * @file Define injected waits and bounded defaults for replay PTY operations.
 * `pty.ts` supplies the default timeouts at composition, while
 * `pty-session.ts` receives the readiness ports for focused tests.
 */
import type {Page} from 'playwright';

export type PtyWaitPorts = Readonly<{
  rendererReady: (page: Page, timeoutMs: number) => Promise<void>;
  condition: (condition: () => Promise<boolean>, timeoutMs: number, message: string) => Promise<void>;
}>;

export type PtyTimeouts = Readonly<{
  rendererReadyMs: number;
  handshakeMs: number;
  acknowledgementMs: number;
  parserMs: number;
  fitDebounceMs: number;
}>;

export const defaultPtyTimeouts: PtyTimeouts = {
  rendererReadyMs: 45_000,
  handshakeMs: 10_000,
  acknowledgementMs: 10_000,
  parserMs: 10_000,
  fitDebounceMs: 500
};
