/** @file Adapts renderer output IPC to per-session output channels. */
import {SessionOutputChannel} from './session-output-channel';
import {
  parseOutputAcknowledgement,
  parseOutputRestoreRequest,
  sessionOutputByteLength
} from './session-output-protocol';
import type {BackpressureDiagnosticsPort} from './runtime/output-diagnostics';
import type {SessionId} from '@shared/types/common';
import type {OutputFlowState, OutputFlowTransition} from './session-output-flow';
import {asSessionId} from './utils/shared-ids';

export type SessionOutputTransition = OutputFlowState & {
  uid: string;
  transition: OutputFlowTransition;
};

/** Session events and PTY controls consumed by the output adapter. */
export type SessionOutputSession = {
  batcher: {flush(): void} | null;
  pty: {pause(): void; resume(): void} | null;
  on(event: 'data' | 'exit' | 'pty ready', listener: (data?: string) => void): void;
};

type SessionOutputData = {
  uid: string;
  channel: SessionOutputChannel;
  data: string | undefined;
};

type SessionOutputRpc = {
  on(event: 'session output ack', listener: (payload: unknown) => void): void;
  on(event: 'session output restore', listener: (payload: unknown) => void): void;
};

export type SessionOutputRouterDiagnostics = Pick<
  BackpressureDiagnosticsPort,
  'recordRejectedIpc' | 'beginSessionOutputBarrier'
>;

const noopDiagnostics: SessionOutputRouterDiagnostics = {
  recordRejectedIpc: () => {},
  beginSessionOutputBarrier: () => () => {}
};

/** Routes window IPC and session events through the same live channel map.
 * Both entry points must reject stale channels after exit or replacement.
 * Keep the diagnostic span around the synchronous lookup and restore so it
 * records closure and exceptions too. The injected port owns logging policy.
 *
 * @example
 * ```ts
 * const router = new SessionOutputRouter(sendData, sendBarrier, report);
 * router.register(rpc);
 * router.attach(uid, session);
 * ```
 */
export class SessionOutputRouter {
  private readonly channels = new Map<string, SessionOutputChannel>();

  constructor(
    private readonly emitData: (data: string) => void,
    private readonly emitBarrier: (payload: {uid: SessionId; token: number; bytes: number}) => void,
    private readonly reportTransition?: (transition: SessionOutputTransition) => void,
    private readonly diagnostics: SessionOutputRouterDiagnostics = noopDiagnostics
  ) {}

  register(rpc: SessionOutputRpc): void {
    rpc.on('session output ack', (payload) => this.handleAcknowledgement(payload));
    rpc.on('session output restore', (payload) => this.handleRestore(payload));
  }

  private handleAcknowledgement(payload: unknown): void {
    const parsed = parseOutputAcknowledgement(payload);
    if (parsed.kind === 'rejected') {
      this.diagnostics.recordRejectedIpc(parsed.warning);
      return;
    }
    const channel = this.channels.get(parsed.payload.uid);
    if (channel && !channel.acknowledge(parsed.payload.bytes)) {
      this.diagnostics.recordRejectedIpc({category: 'out-of-range-ack', uid: parsed.payload.uid});
    }
  }

  private handleRestore(payload: unknown): void {
    const parsed = parseOutputRestoreRequest(payload);
    if (parsed.kind === 'rejected') {
      this.diagnostics.recordRejectedIpc(parsed.warning);
      return;
    }
    const finish = this.diagnostics.beginSessionOutputBarrier();
    let outcome: 'barrier-emitted' | 'session-closed' | 'failed' = 'session-closed';
    try {
      if (this.channels.get(parsed.payload.uid)?.restore(parsed.payload.token)) outcome = 'barrier-emitted';
    } catch (error) {
      outcome = 'failed';
      throw error;
    } finally {
      finish(outcome);
    }
  }

  attach(uid: string, session: SessionOutputSession): void {
    this.close(uid);
    const channel = this.createChannel(uid, session);
    this.channels.set(uid, channel);
    this.bindSessionEvents(uid, session, channel);
  }

  private createChannel(uid: string, session: SessionOutputSession): SessionOutputChannel {
    return new SessionOutputChannel({
      setPaused: (paused) => {
        if (paused) session.pty?.pause();
        else session.pty?.resume();
      },
      flush: () => session.batcher?.flush(),
      emitBarrier: (token, bytes) => this.emitBarrier({uid: asSessionId(uid), token, bytes}),
      reportTransition: (transition, state) => this.reportTransition?.({uid, transition, ...state})
    });
  }

  private bindSessionEvents(uid: string, session: SessionOutputSession, channel: SessionOutputChannel): void {
    session.on('data', (data) => {
      this.forwardSessionData({uid, channel, data});
    });
    session.on('pty ready', () => {
      if (this.isCurrent(uid, channel)) channel.reapplyPause();
    });
    session.on('exit', () => {
      this.close(uid, channel);
    });
  }

  private forwardSessionData({uid, channel, data}: SessionOutputData): void {
    if (!this.isCurrent(uid, channel)) return;
    const bytes = sessionOutputByteLength({uid, data});
    if (bytes === undefined || data === undefined) return;
    channel.recordProduced(bytes);
    this.emitData(data);
  }

  close(uid: string, expectedChannel?: SessionOutputChannel): void {
    const channel = this.channels.get(uid);
    if (!channel) return;
    if (expectedChannel !== undefined && channel !== expectedChannel) return;
    channel.close();
    this.channels.delete(uid);
  }

  closeAll(): void {
    for (const [uid, channel] of this.channels) this.close(uid, channel);
  }

  private isCurrent(uid: string, channel: SessionOutputChannel): boolean {
    return this.channels.get(uid) === channel;
  }
}
