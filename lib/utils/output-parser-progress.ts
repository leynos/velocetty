/** @file Tracks bytes accepted by xterm and coalesces parser acknowledgements. */
import {advanceOffset} from '@shared/offset-policy';
import {acceptsCompletion, isOutputByteOffset} from '@shared/offset-admission';

export type OutputAcknowledgement = (bytes: number) => void;
export type OutputAcknowledgementScheduler = (callback: () => void) => void;

export const scheduleOutputAcknowledgement: OutputAcknowledgementScheduler = (callback) => queueMicrotask(callback);

/** Maintains cumulative source offsets while terminal chunks are parsed.
 * Example: recordReceivedBytes(2) reserves two UTF-8 bytes.
 */
export class OutputParserProgress {
  private receivedBytes = 0;
  private completedBytes = 0;
  private pendingAcknowledgement: {bytes: number; acknowledge: OutputAcknowledgement} | undefined;
  private acknowledgementScheduled = false;
  private isClosed = false;

  constructor(private readonly scheduleAcknowledgement = scheduleOutputAcknowledgement) {}

  /** Reserves transport bytes before plugin decoration. Example: recordReceivedBytes(2) returns 2. */
  recordReceivedBytes(bytes: number): number {
    if (this.isClosed || !isOutputByteOffset(bytes)) throw new RangeError('Invalid PTY receipt');
    const next = advanceOffset(this.receivedBytes, bytes);
    if (bytes > 0 && next === this.receivedBytes) {
      this.close();
      throw new RangeError('PTY byte offset exhausted');
    }
    this.receivedBytes = next;
    return this.receivedBytes;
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
