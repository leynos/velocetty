/** @file Routes PTY output acknowledgements and restore barriers. */
import {z} from 'zod';

import {asSessionId} from './utils/shared-ids';
import {SessionOutputFlow} from './session-output-flow';

export type SessionOutputTransition = {
  uid: string;
  transition: 'paused' | 'resumed' | 'reapplied';
  producedBytes: number;
  acknowledgedBytes: number;
  pendingBytes: number;
  pauseCount: number;
  resumeCount: number;
  reapplyCount: number;
};

type SessionOutputSession = {
  batcher: {flush(): void} | null;
  pty: {pause(): void; resume(): void} | null;
  on(event: 'data' | 'exit' | 'pty ready', listener: (data?: string) => void): void;
};

type SessionOutputRpc = {
  on(event: 'session output ack', listener: (payload: unknown) => void): void;
  on(event: 'session output restore', listener: (payload: unknown) => void): void;
};

const outputAckSchema = z.object({uid: z.uuid(), bytes: z.number().int().nonnegative()});
const outputRestoreSchema = z.object({uid: z.uuid(), token: z.number().int().nonnegative()});

/** Owns per-session output flow state and its main-process IPC handlers.
 *
 * @example
 * ```ts
 * const router = new SessionOutputRouter((data) => rpc.emit('session data', data), (barrier) => rpc.emit('session output barrier', barrier));
 * router.register(rpc);
 * router.attach(uid, session);
 * ```
 */
export class SessionOutputRouter {
  private readonly sessions = new Map<string, SessionOutputSession>();
  private readonly flows = new Map<string, SessionOutputFlow>();

  constructor(
    private readonly emitData: (data: string) => void,
    private readonly emitBarrier: (payload: {uid: string; token: number; bytes: number}) => void,
    private readonly reportTransition?: (transition: SessionOutputTransition) => void
  ) {}

  register(rpc: SessionOutputRpc): void {
    rpc.on('session output ack', (payload) => {
      const parsed = outputAckSchema.safeParse(payload);
      if (!parsed.success) return;
      this.flows.get(parsed.data.uid)?.acknowledge(parsed.data.bytes);
    });
    rpc.on('session output restore', (payload) => {
      const parsed = outputRestoreSchema.safeParse(payload);
      if (!parsed.success) return;
      this.restore(parsed.data.uid, parsed.data.token);
    });
  }

  attach(uid: string, session: SessionOutputSession): void {
    this.close(uid);
    this.sessions.set(uid, session);
    const flow = new SessionOutputFlow(
      (paused) => {
        if (paused) session.pty?.pause();
        else session.pty?.resume();
      },
      (transition, state) => this.reportTransition?.({uid, transition, ...state})
    );
    this.flows.set(uid, flow);

    session.on('data', (data) => {
      if (!this.isCurrent(uid, flow) || data === undefined) return;
      const payload = data.slice(uid.length);
      flow.recordProduced(Buffer.byteLength(payload, 'utf8'));
      this.emitData(data);
    });
    session.on('pty ready', () => {
      if (this.isCurrent(uid, flow)) flow.reapplyPause();
    });
    session.on('exit', () => this.close(uid, flow));
  }

  close(uid: string, expectedFlow?: SessionOutputFlow): void {
    const flow = this.flows.get(uid);
    if (!flow) return;
    if (expectedFlow !== undefined && flow !== expectedFlow) return;
    flow.close();
    this.flows.delete(uid);
    this.sessions.delete(uid);
  }

  closeAll(): void {
    for (const [uid, flow] of this.flows) this.close(uid, flow);
  }

  private restore(uid: string, token: number): void {
    const session = this.sessions.get(uid);
    const flow = this.flows.get(uid);
    if (!session || !flow) return;
    session.batcher?.flush();
    this.emitBarrier({uid: asSessionId(uid), token, bytes: flow.produced});
  }

  private isCurrent(uid: string, flow: SessionOutputFlow): boolean {
    return this.flows.get(uid) === flow;
  }
}
