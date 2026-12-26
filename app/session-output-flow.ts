/** @file Tracks unparsed PTY bytes for SessionOutputChannel and requests pause or resume. */

import {advanceOffset, pendingBytes, remainPaused} from './utils/offset-policy';
import {acceptsCompletion, isOutputByteOffset} from './utils/offset-admission';

export const OUTPUT_HIGH_WATER_BYTES = 512 * 1024;
export const OUTPUT_LOW_WATER_BYTES = 128 * 1024;

export type OutputFlowTransition = 'paused' | 'resumed' | 'reapplied';
export type OutputFlowState = {
  producedBytes: number;
  acknowledgedBytes: number;
  pendingBytes: number;
  pauseCount: number;
  resumeCount: number;
  reapplyCount: number;
};

/** Backpressure and restore barriers for one terminal stream.
 *
 * @example
 * ```ts
 * const flow = new SessionOutputFlow((paused) => {
 *   if (paused) pty.pause();
 *   else pty.resume();
 * });
 * flow.recordProduced(256);
 * flow.acknowledge(256);
 * ```
 */
export class SessionOutputFlow {
  private producedBytes = 0;
  private acknowledgedBytes = 0;
  private isPaused = false;
  private isClosed = false;
  private pauseCount = 0;
  private resumeCount = 0;
  private reapplyCount = 0;

  constructor(
    private readonly setPaused: (paused: boolean) => void,
    private readonly reportTransition?: (transition: OutputFlowTransition, state: OutputFlowState) => void
  ) {}

  get produced(): number {
    return this.producedBytes;
  }

  recordProduced(bytes: number): number {
    if (this.isClosed) return this.producedBytes;
    if (!isOutputByteOffset(bytes) || bytes === 0) return this.producedBytes;
    const next = advanceOffset(this.producedBytes, bytes);
    if (next === this.producedBytes) {
      this.close();
      return this.producedBytes;
    }
    this.producedBytes = next;
    if (!this.isPaused && this.shouldPause()) {
      this.setPaused(true);
      this.isPaused = true;
      this.pauseCount += 1;
      this.report('paused');
    }
    return this.producedBytes;
  }

  acknowledge(bytes: number): boolean {
    if (this.isClosed) return false;
    if (!acceptsCompletion(this.acknowledgedBytes, this.producedBytes, bytes)) return false;
    if (bytes === this.acknowledgedBytes) return true;
    this.acknowledgedBytes = bytes;
    if (this.isPaused && !this.shouldPause()) {
      this.setPaused(false);
      this.isPaused = false;
      this.resumeCount += 1;
      this.report('resumed');
    }
    return true;
  }

  private shouldPause(): boolean {
    return remainPaused(this.isPaused, this.pendingBytes, OUTPUT_LOW_WATER_BYTES, OUTPUT_HIGH_WATER_BYTES);
  }

  reapplyPause(): void {
    if (this.isClosed || !this.isPaused) return;
    this.setPaused(true);
    this.reapplyCount += 1;
    this.report('reapplied');
  }

  close(): void {
    this.isClosed = true;
  }

  private report(transition: OutputFlowTransition): void {
    this.reportTransition?.(transition, {
      producedBytes: this.producedBytes,
      acknowledgedBytes: this.acknowledgedBytes,
      pendingBytes: this.pendingBytes,
      pauseCount: this.pauseCount,
      resumeCount: this.resumeCount,
      reapplyCount: this.reapplyCount
    });
  }

  private get pendingBytes(): number {
    return pendingBytes(this.producedBytes, this.acknowledgedBytes);
  }
}
