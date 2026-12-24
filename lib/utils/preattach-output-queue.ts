/** @file Preserves FIFO terminal writes queued before xterm attachment. */
export type PendingTerminalWrite = {
  data: string;
  done: (bytes: number) => void;
  bytes: number | null;
  onParsed?: () => void;
};

/** Buffers startup output so attachment submits it before any later writes.
 * Example: enqueue(startup); drain() returns startup ahead of subsequent output.
 */
export class PreAttachOutputQueue {
  private pending: PendingTerminalWrite[] = [];

  enqueue(write: PendingTerminalWrite): void {
    this.pending.push(write);
  }

  drain(): PendingTerminalWrite[] {
    const writes = this.pending;
    this.pending = [];
    return writes;
  }

  clear(): void {
    this.pending = [];
  }
}
