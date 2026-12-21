/** @file Tracks ordered PTY bytes awaiting renderer parsing. */

export const OUTPUT_HIGH_WATER_BYTES = 512 * 1024;
export const OUTPUT_LOW_WATER_BYTES = 128 * 1024;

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

  constructor(private readonly setPaused: (paused: boolean) => void) {}

  get produced(): number {
    return this.producedBytes;
  }

  recordProduced(bytes: number): number {
    if (this.isClosed) return this.producedBytes;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return this.producedBytes;
    this.producedBytes += bytes;
    if (!this.isPaused && this.pendingBytes >= OUTPUT_HIGH_WATER_BYTES) {
      this.setPaused(true);
      this.isPaused = true;
    }
    return this.producedBytes;
  }

  acknowledge(bytes: number): boolean {
    if (this.isClosed || !Number.isSafeInteger(bytes)) return false;
    if (!this.isAcknowledgementInRange(bytes)) return false;
    if (bytes === this.acknowledgedBytes) return true;
    this.acknowledgedBytes = bytes;
    if (this.isPaused && this.pendingBytes <= OUTPUT_LOW_WATER_BYTES) {
      this.setPaused(false);
      this.isPaused = false;
    }
    return true;
  }

  private isAcknowledgementInRange(bytes: number): boolean {
    return bytes >= this.acknowledgedBytes && bytes <= this.producedBytes;
  }

  reapplyPause(): void {
    if (!this.isClosed && this.isPaused) this.setPaused(true);
  }

  close(): void {
    this.isClosed = true;
  }

  private get pendingBytes(): number {
    return this.producedBytes - this.acknowledgedBytes;
  }
}
