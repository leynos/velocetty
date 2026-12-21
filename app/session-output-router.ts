/** @file Adapts renderer output IPC to per-session output channels. */
import {z} from 'zod';

import {SessionOutputChannel} from './session-output-channel';
import type {BackpressureDiagnosticsPort, BackpressureWarning} from './runtime/output-diagnostics';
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

const outputAckSchema = z.object({uid: z.uuid(), bytes: z.number().int().nonnegative()});
const outputRestoreSchema = z.object({uid: z.uuid(), token: z.number().int().nonnegative()});
const outputUidSchema = z.object({uid: z.uuid()});

/** Owns registered output IPC events and maps them to per-session channels.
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
    const parsed = outputAckSchema.safeParse(payload);
    if (!parsed.success) {
      this.recordInvalidPayload(payload);
      return;
    }
    const channel = this.channels.get(parsed.data.uid);
    if (channel && !channel.acknowledge(parsed.data.bytes)) {
      this.diagnostics.recordRejectedIpc({category: 'out-of-range-ack', uid: asSessionId(parsed.data.uid)});
    }
  }

  private handleRestore(payload: unknown): void {
    const parsed = outputRestoreSchema.safeParse(payload);
    if (!parsed.success) {
      this.recordInvalidPayload(payload);
      return;
    }
    const finish = this.diagnostics.beginSessionOutputBarrier();
    let outcome: 'barrier-emitted' | 'session-closed' | 'failed' = 'session-closed';
    try {
      if (this.channels.get(parsed.data.uid)?.restore(parsed.data.token)) outcome = 'barrier-emitted';
    } catch (error) {
      outcome = 'failed';
      throw error;
    } finally {
      finish(outcome);
    }
  }

  private recordInvalidPayload(payload: unknown): void {
    const parsedUid = outputUidSchema.safeParse(payload);
    const warning: BackpressureWarning = parsedUid.success
      ? {category: 'invalid-payload', uid: asSessionId(parsedUid.data.uid)}
      : {category: 'invalid-payload'};
    this.diagnostics.recordRejectedIpc(warning);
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
    if (data === undefined) return;
    if (!this.isCurrent(uid, channel)) return;
    if (!data.startsWith(uid)) return;
    const output = data.slice(uid.length);
    if (output.length === 0) return;
    channel.recordProduced(Buffer.byteLength(output, 'utf8'));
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
