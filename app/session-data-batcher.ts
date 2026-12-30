/** @file Decodes PTY chunks for Session and batches ordered output until a timer or explicit flush. */
import {utf8ByteLength} from './utils/utf8-byte-length';
import {canPublishBatch, finishOnce, shouldFlushBatch} from './session-batch-policy';
import {StringDecoder} from 'node:string_decoder';

import {PTY_BATCH_DURATION_MS, PTY_BATCH_MAX_BYTES} from './constants/runtime-telemetry';

/** Schedules a single flush and returns its cancellation function. */
export type FlushScheduler = (callback: () => void) => () => void;

const scheduleFlush: FlushScheduler = (callback) => {
  const timer = setTimeout(callback, PTY_BATCH_DURATION_MS);
  return () => clearTimeout(timer);
};

/** Batches decoded PTY bytes for ordered delivery to the renderer.
 *
 * @example
 * ```ts
 * const batcher = new DataBatcher(uid, (data) => send(data));
 * batcher.write(Buffer.from('terminal output'));
 * batcher.flush();
 * ```
 */
export default class DataBatcher {
  uid: string;
  onFlush: (data: string) => void;
  decoder: StringDecoder;
  data!: string;
  dataBytes!: number;
  hasData = false;
  private isFinished = false;

  get finished(): boolean {
    return this.isFinished;
  }
  cancelScheduledFlush: (() => void) | null = null;
  constructor(
    uid: string,
    onFlush: (data: string) => void,
    private readonly schedule: FlushScheduler = scheduleFlush
  ) {
    this.uid = uid;
    this.onFlush = onFlush;
    this.decoder = new StringDecoder('utf8');

    this.reset();
  }

  reset() {
    this.data = this.uid;
    this.dataBytes = utf8ByteLength(this.uid);
    this.cancelScheduledFlush?.();
    this.cancelScheduledFlush = null;
    this.hasData = false;
  }

  private appendedBytes(decoded: string, bytes: number): number {
    // Joining two lone surrogates replaces two three-byte U+FFFDs with one
    // four-byte scalar. Never join across the UID or an emitted frame.
    const joinsPair = this.hasData && /^[\uDC00-\uDFFF]/.test(decoded) && /[\uD800-\uDBFF]$/.test(this.data);
    return joinsPair ? bytes - 2 : bytes;
  }

  write(chunk: Buffer | string) {
    if (this.isFinished) return;
    // A string already represents decoded output. Drain an earlier byte
    // fragment first so replacement cannot overtake that string.
    const decoded = Buffer.isBuffer(chunk) ? this.decoder.write(chunk) : this.decoder.end() + chunk;
    this.append(decoded);
  }

  /** Drain decoder carry before any diagnostic. Example: finish('closed'). */
  finish(message = '') {
    if (!finishOnce(this.isFinished)) return;
    this.isFinished = true;
    const tail = this.decoder.end() + message;
    if (tail) this.append(tail);
    this.flush();
  }

  private append(decoded: string) {
    const chunkBytes = utf8ByteLength(decoded);
    const appended = this.appendedBytes(decoded, chunkBytes);
    const previous = shouldFlushBatch(this.dataBytes, appended, PTY_BATCH_MAX_BYTES) ? this.takeBatch() : null;

    // A listener can synchronously finish this PTY. Make the incoming chunk
    // visible to finish() before giving the preceding batch to that listener.
    this.data += decoded;
    this.dataBytes += previous === null ? appended : chunkBytes;
    this.hasData ||= decoded.length > 0;
    if (previous !== null) this.onFlush(previous);

    if (!this.isFinished && !this.cancelScheduledFlush) {
      // A late callback must never clear a newer batch's cancellation handle.
      let active = true;
      const cancel = this.schedule(() => {
        if (!canPublishBatch(this.isFinished, active)) return;
        active = false;
        this.cancelScheduledFlush = null;
        this.flush();
      });
      this.cancelScheduledFlush = () => {
        active = false;
        cancel();
      };
    }
  }

  private takeBatch(): string | null {
    const data = this.hasData ? this.data : null;
    this.reset();
    return data;
  }

  flush() {
    const data = this.takeBatch();
    if (data !== null) this.onFlush(data);
  }
}
