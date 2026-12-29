/** @file Tracks bytes accepted by xterm and coalesces parser acknowledgements. */
import {decideOffsetAdvance} from '@shared/offset-policy';
import {acceptsCompletion, isOutputByteOffset} from '@shared/offset-admission';
import type {OffsetDecision} from '@shared/offset-policy';

export type OutputAcknowledgement = (bytes: number) => void;
export type OutputAcknowledgementScheduler = (callback: () => void) => void;
export type OutputParserInitialOffsets = {receivedBytes: number; completedBytes: number};

export const scheduleOutputAcknowledgement: OutputAcknowledgementScheduler = (callback) => queueMicrotask(callback);

/** Checks the offset pair before it seeds parser state. Example: received 2 and completed 1 is valid. */
function hasValidInitialOffsets(offsets: OutputParserInitialOffsets): boolean {
  if (!isOutputByteOffset(offsets.receivedBytes)) return false;
  if (!isOutputByteOffset(offsets.completedBytes)) return false;
  return offsets.completedBytes <= offsets.receivedBytes;
}

/** Maintains cumulative source offsets while terminal chunks are parsed.
 * Example: recordReceivedBytes(2) reserves two UTF-8 bytes.
 */
export class OutputParserProgress {
  private receivedBytes: number;
  private completedBytes: number;
  private pendingAcknowledgement: {bytes: number; acknowledge: OutputAcknowledgement} | undefined;
  private acknowledgementScheduled = false;
  private isClosed = false;

  constructor(
    private readonly scheduleAcknowledgement = scheduleOutputAcknowledgement,
    initialOffsets?: OutputParserInitialOffsets
  ) {
    const offsets = initialOffsets ?? {receivedBytes: 0, completedBytes: 0};
    if (!hasValidInitialOffsets(offsets)) throw new RangeError('Invalid initial parser output offsets');
    this.receivedBytes = offsets.receivedBytes;
    this.completedBytes = offsets.completedBytes;
  }

  /** Reserves transport bytes before plugin decoration. Example: recordReceivedBytes(2) accepts total 2. */
  recordReceivedBytes(bytes: number): OffsetDecision {
    if (this.isClosed) return {kind: 'refused', reason: 'closed', total: this.receivedBytes};
    const decision = decideOffsetAdvance(this.receivedBytes, bytes);
    if (decision.kind === 'refused') {
      if (decision.reason === 'exhausted') this.close();
      return decision;
    }
    this.receivedBytes = decision.total;
    return decision;
  }

  /** Records a completed xterm write and coalesces its cumulative ack per task turn. */
  complete(bytes: number | null, acknowledge: OutputAcknowledgement): void {
    if (this.isClosed || bytes === null) return;
    if (!acceptsCompletion(this.completedBytes, this.receivedBytes, bytes)) return;
    this.completedBytes = bytes;
    this.pendingAcknowledgement = {bytes, acknowledge};
    if (this.acknowledgementScheduled) return;
    this.acknowledgementScheduled = true;
    this.scheduleAcknowledgement(() => {
      this.acknowledgementScheduled = false;
      const pending = this.pendingAcknowledgement;
      this.pendingAcknowledgement = undefined;
      if (!this.isClosed && pending) pending.acknowledge(pending.bytes);
    });
  }

  get received(): number {
    return this.receivedBytes;
  }

  get completed(): number {
    return this.completedBytes;
  }

  close(): void {
    this.isClosed = true;
    this.pendingAcknowledgement = undefined;
  }
}
