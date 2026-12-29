/** @file Tracks unparsed PTY bytes for SessionOutputChannel and requests pause or resume. */

import {decideOffsetAdvance, pendingBytes, remainPaused} from './utils/offset-policy';
import {acceptsCompletion, isOutputByteOffset} from './utils/offset-admission';
import type {OffsetDecision} from './utils/offset-policy';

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
export type OutputFlowInitialOffsets = {producedBytes: number; acknowledgedBytes: number};

/** Checks the offset pair before it seeds a flow. Example: produced 2 and acknowledged 1 is valid. */
function hasValidInitialOffsets(offsets: OutputFlowInitialOffsets): boolean {
  if (!isOutputByteOffset(offsets.producedBytes)) return false;
  if (!isOutputByteOffset(offsets.acknowledgedBytes)) return false;
  return offsets.acknowledgedBytes <= offsets.producedBytes;
}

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
  private producedBytes: number;
  private acknowledgedBytes: number;
  private isPaused = false;
  private isClosed = false;
  private pauseCount = 0;
  private resumeCount = 0;
  private reapplyCount = 0;

  constructor(
    private readonly setPaused: (paused: boolean) => void,
    private readonly reportTransition?: (transition: OutputFlowTransition, state: OutputFlowState) => void,
    initialOffsets?: OutputFlowInitialOffsets
  ) {
    const offsets = initialOffsets ?? {producedBytes: 0, acknowledgedBytes: 0};
    if (!hasValidInitialOffsets(offsets)) throw new RangeError('Invalid initial PTY output offsets');
    this.producedBytes = offsets.producedBytes;
    this.acknowledgedBytes = offsets.acknowledgedBytes;
  }

  get produced(): number {
    return this.producedBytes;
  }

  recordProduced(bytes: number): OffsetDecision {
    if (this.isClosed) return {kind: 'refused', reason: 'closed', total: this.producedBytes};
    const decision = decideOffsetAdvance(this.producedBytes, bytes);
    if (decision.kind === 'refused') {
      if (decision.reason === 'exhausted') this.close();
      return decision;
    }
    if (decision.total === this.producedBytes) return decision;
    this.producedBytes = decision.total;
    if (!this.isPaused && this.shouldPause()) {
      this.setPaused(true);
      this.isPaused = true;
      this.pauseCount += 1;
      this.report('paused');
    }
    return decision;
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
