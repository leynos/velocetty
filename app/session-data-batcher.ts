/** @file Decodes PTY chunks for Session and batches ordered output until a timer or explicit flush. */
import {utf8ByteLength} from './utils/utf8-byte-length';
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
    // A restore flush can leave a partial code point inside StringDecoder.
    // Charge all its bytes to the batch where that character actually appears.
    const decoded = Buffer.isBuffer(chunk) ? this.decoder.write(chunk) : chunk;
    const chunkBytes = utf8ByteLength(decoded);
    let appended = this.appendedBytes(decoded, chunkBytes);
    if (this.dataBytes + appended >= PTY_BATCH_MAX_BYTES) {
      this.flush();
      // The callback may have started another batch.
      appended = this.appendedBytes(decoded, chunkBytes);
    }

    this.data += decoded;
    this.dataBytes += appended;
    this.hasData ||= decoded.length > 0;

    if (!this.cancelScheduledFlush) {
      // A late callback must never clear a newer batch's cancellation handle.
      let active = true;
      const cancel = this.schedule(() => {
        if (!active) return;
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

  flush() {
    this.cancelScheduledFlush?.();
    this.cancelScheduledFlush = null;
    if (!this.hasData) return;
    // Reset before emitting to allow for potential reentrancy
    const data = this.data;
    this.reset();

    this.onFlush(data);
  }
}
