/** @file Owns ordered parser backpressure for one PTY output stream. */
import {SessionOutputFlow} from './session-output-flow';
import type {OutputFlowState, OutputFlowTransition} from './session-output-flow';

export type SessionOutputChannelPorts = {
  setPaused: (paused: boolean) => void;
  flush: () => void;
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

  constructor(private readonly ports: SessionOutputChannelPorts) {
    this.flow = new SessionOutputFlow(ports.setPaused, (transition, state) =>
      ports.reportTransition(transition, state)
    );
  }

  recordProduced(bytes: number): void {
    if (this.isOpen()) this.flow.recordProduced(bytes);
  }

  acknowledge(bytes: number): boolean {
    return this.flow.acknowledge(bytes);
  }

  restore(token: number): boolean {
    if (!this.isOpen()) return false;
    this.ports.flush();
    if (!this.isOpen()) return false;
    this.ports.emitBarrier(token, this.flow.produced);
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
