/** @file Compose one terminal pane's OSC 52 parser and disposable policy.
 * Term in term.tsx registers createTermClipboardHandler. It connects
 * createOsc52ProtocolHandler in osc52-protocol.ts to paneClipboard in
 * osc52.ts and createClipboardPresenter in osc52-prompt.ts.
 */
import {asSessionId, type SessionId} from '@shared/types/common';
import type {Osc52Mode} from '@shared/types/clipboard';

import {createClipboardPresenter} from './osc52-prompt';
import {OSC52_PROMPT_TIMEOUT_MS, paneClipboard, type ClipboardConsentLimiter} from './osc52';
import type {ClipboardDiagnostic} from './osc52-protocol';
import {createOsc52ProtocolHandler} from './osc52-protocol';

/** Renderer transport capabilities used by one pane's OSC 52 handler. */
export type TermClipboardTransport = Readonly<{
  getMode: (uid: SessionId) => Promise<Osc52Mode>;
  readText: () => Promise<string>;
  writeText: (text: string) => Promise<void>;
  sendReply: (uid: SessionId, data: string) => void;
}>;

/** Monotonic time and cancellable timeout supplied by the renderer. */
export type TermClipboardTimer = Readonly<{
  now: () => number;
  schedule: (deny: () => void, delayMs: number) => () => void;
}>;

/** Dependencies needed to bind parser operations to one terminal pane. */
export type TermClipboardHandlerPorts = Readonly<{
  uid: string;
  limiter: ClipboardConsentLimiter;
  isActive: () => boolean;
  getContainer: () => HTMLElement | null;
  transport: TermClipboardTransport;
  timer: TermClipboardTimer;
  report: (reason: ClipboardDiagnostic) => void;
}>;

/** The xterm callback and its pane-owned cancellation handle. */
export type TermClipboardHandler = Readonly<{
  handler: (data: string) => Promise<boolean>;
  disposable: Readonly<{dispose: () => void}>;
}>;

/**
 * Composes the policy and protocol adapters for one terminal pane.
 *
 * The shared limiter and diagnostic sink are supplied by the renderer root;
 * pane lifetime, prompt presentation, and reply routing stay local to this
 * handler.
 */
export function createTermClipboardHandler(ports: TermClipboardHandlerPorts): TermClipboardHandler {
  const uid = asSessionId(ports.uid);
  const mode = () => ports.transport.getMode(uid);
  const confirmRead = createClipboardPresenter(ports.timer, OSC52_PROMPT_TIMEOUT_MS);
  const policy = paneClipboard(
    {
      mode,
      now: ports.timer.now,
      isActive: ports.isActive,
      confirmRead: (signal) => confirmRead({container: ports.getContainer(), isActive: ports.isActive}, signal),
      read: ports.transport.readText
    },
    {
      mode,
      isActive: ports.isActive,
      write: ports.transport.writeText
    },
    ports.limiter
  );
  const handler = createOsc52ProtocolHandler({
    policy,
    report: (reason) => {
      try {
        ports.report(reason);
      } catch {
        // A diagnostic sink must not change a terminal operation's result.
      }
    },
    reply: (data) => ports.transport.sendReply(uid, data)
  });

  return {handler, disposable: {dispose: () => policy.dispose()}};
}
