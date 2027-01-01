/** @file Adapts renderer output IPC to per-session output channels. */
import {isObject, isString} from './utils/runtime-guards';
import {SessionOutputChannel} from './session-output-channel';
import type {SessionOutputChannelPorts} from './session-output-channel';
import {
  parseOutputAcknowledgement,
  parseOutputRestoreRequest,
  sessionOutputByteLength
} from './session-output-protocol';
import {traceSessionOutputBarrier, type BackpressureDiagnosticsPort} from './runtime/output-diagnostics';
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
  afterOutputDelivery?(ready: () => void): void;
  pty: {pause(): void; resume(): void} | null;
  exit(): void;
  on(event: 'data' | 'exit' | 'pty ready', listener: (data?: string) => void): void;
};

type SessionOutputData = {
  uid: string;
  session: SessionOutputSession;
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
export type SessionOutputChannelFactory = (uid: string, ports: SessionOutputChannelPorts) => SessionOutputChannel;
export type SessionOutputExhaustionHandler = (uid: string, session: SessionOutputSession) => void;
export type SessionOutputRouterOptions = {
  onOutputOffsetExhausted?: SessionOutputExhaustionHandler | undefined;
  channelFactory?: SessionOutputChannelFactory | undefined;
};

/**
 * Resolve a renderer exit request against the current window sessions.
 * For example, an exit for an already removed pane leaves its peers running.
 */
export function createSessionExitHandler(sessions: ReadonlyMap<string, SessionOutputSession>) {
  return (request: unknown) => {
    if (!isObject(request) || !('uid' in request)) return;
    const {uid} = request;
    if (isString(uid)) sessions.get(uid)?.exit();
  };
}

/** Creates a stale-safe exit callback. Example: replacing a session keeps the replacement alive. */
export function createSessionOutputExhaustionHandler(
  sessions: ReadonlyMap<string, SessionOutputSession>
): SessionOutputExhaustionHandler {
  return (uid, expectedSession) => {
    if (sessions.get(uid) === expectedSession) expectedSession.exit();
  };
}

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
  private readonly onOutputOffsetExhausted: SessionOutputExhaustionHandler;
  private readonly channelFactory: SessionOutputChannelFactory;

  constructor(
    private readonly emitData: (data: string) => void,
    private readonly emitBarrier: (payload: {uid: SessionId; token: number; bytes: number}) => void,
    private readonly reportTransition?: (transition: SessionOutputTransition) => void,
    private readonly diagnostics: SessionOutputRouterDiagnostics = noopDiagnostics,
    options: SessionOutputRouterOptions = {}
  ) {
    this.onOutputOffsetExhausted = options.onOutputOffsetExhausted ?? (() => {});
    this.channelFactory = options.channelFactory ?? ((_uid, ports) => new SessionOutputChannel(ports));
  }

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
    const {uid, token} = parsed.payload;
    traceSessionOutputBarrier(this.diagnostics, () => this.channels.get(uid)?.restore(token));
  }

  attach(uid: string, session: SessionOutputSession): void {
    this.close(uid);
    const channel = this.createChannel(uid, session);
    this.channels.set(uid, channel);
    this.bindSessionEvents(uid, session, channel);
  }

  private createChannel(uid: string, session: SessionOutputSession): SessionOutputChannel {
    return this.channelFactory(uid, {
      setPaused: (paused) => {
        if (paused) session.pty?.pause();
        else session.pty?.resume();
      },
      flush: () => session.batcher?.flush(),
      afterDelivery: session.afterOutputDelivery?.bind(session),
      emitBarrier: (token, bytes) => this.emitBarrier({uid: asSessionId(uid), token, bytes}),
      reportTransition: (transition, state) => this.reportTransition?.({uid, transition, ...state})
    });
  }

  private bindSessionEvents(uid: string, session: SessionOutputSession, channel: SessionOutputChannel): void {
    session.on('data', (data) => {
      this.forwardSessionData({uid, session, channel, data});
    });
    session.on('pty ready', () => {
      if (this.isCurrent(uid, channel)) channel.reapplyPause();
    });
    session.on('exit', () => {
      this.close(uid, channel);
    });
  }

  private forwardSessionData({uid, session, channel, data}: SessionOutputData): void {
    if (!this.isCurrent(uid, channel)) return;
    const bytes = sessionOutputByteLength({uid, data});
    if (bytes === undefined || data === undefined) return;
    const result = channel.recordProduced(bytes);
    if (result.kind === 'refused') {
      if (!this.isCurrent(uid, channel)) return;
      if (result.reason === 'exhausted') {
        this.close(uid, channel);
        this.diagnostics.recordRejectedIpc({category: 'output-offset-exhausted', side: 'main'});
        this.onOutputOffsetExhausted(uid, session);
      } else if (result.reason === 'invalid') {
        this.diagnostics.recordRejectedIpc({category: 'invalid-payload'});
      }
      return;
    }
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
