/** @file Owns ordered parser backpressure for one PTY output stream. */
import {SessionOutputFlow} from './session-output-flow';
import type {OutputFlowInitialOffsets, OutputFlowState, OutputFlowTransition} from './session-output-flow';
import type {OffsetDecision} from './utils/offset-policy';

export type SessionOutputChannelPorts = {
  setPaused: (paused: boolean) => void;
  flush: () => void;
  afterDelivery?: ((ready: () => void) => void) | undefined;
  emitBarrier: (token: number, bytes: number) => void;
  reportTransition: (transition: OutputFlowTransition, state: OutputFlowState) => void;
};

/** Tracks produced and acknowledged bytes, pausing output at its watermarks.
 *
 * @example
 * ```ts
 * const channel = new SessionOutputChannel({setPaused, flush, emitBarrier, reportTransition});
 * channel.recordProduced(batchBytes);
 * channel.acknowledge(completedBytes);
 * ```
 */
export class SessionOutputChannel {
  private isClosed = false;
  private readonly flow: SessionOutputFlow;

  constructor(
    private readonly ports: SessionOutputChannelPorts,
    initialOffsets?: OutputFlowInitialOffsets
  ) {
    this.flow = new SessionOutputFlow(
      ports.setPaused,
      (transition, state) => ports.reportTransition(transition, state),
      initialOffsets
    );
  }

  recordProduced(bytes: number): OffsetDecision {
    if (!this.isOpen()) return {kind: 'refused', reason: 'closed', total: this.flow.produced};
    const decision = this.flow.recordProduced(bytes);
    if (decision.kind === 'refused' && decision.reason === 'exhausted') this.close();
    return decision;
  }

  acknowledge(bytes: number): boolean {
    return this.flow.acknowledge(bytes);
  }

  restore(token: number): boolean {
    if (!this.isOpen()) return false;
    this.ports.flush();
    if (!this.isOpen()) return false;
    // A nested flush may have queued frames behind the listener requesting
    // restore. Sample the offset only when those frames have been delivered.
    const emit = () => {
      if (this.isOpen()) this.ports.emitBarrier(token, this.flow.produced);
    };
    if (this.ports.afterDelivery) this.ports.afterDelivery(emit);
    else emit();
    return true;
  }

  reapplyPause(): void {
    if (this.isOpen()) this.flow.reapplyPause();
  }

  close(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.flow.close();
  }

  private isOpen(): boolean {
    return !this.isClosed;
  }
}
