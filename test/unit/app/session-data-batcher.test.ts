/** @file UTF-8 preservation and scheduled flush cancellation for PTY batches. */
import {isString} from '../../../app/utils/runtime-guards';
import {describe, expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../../testUtils/fast-check-runs';
import {PTY_BATCH_MAX_BYTES} from '../../../app/constants/runtime-telemetry';

import DataBatcher from '../../../app/session-data-batcher';
import type {FlushScheduler} from '../../../app/session-data-batcher';

type ScheduledFlush = {callback: () => void; cancelled: boolean};

const createFlushScheduler = () => {
  const scheduled: ScheduledFlush[] = [];
  const schedule: FlushScheduler = (callback) => {
    const flush = {callback, cancelled: false};
    scheduled.push(flush);
    return () => {
      flush.cancelled = true;
    };
  };
  return {schedule, scheduled};
};

describe('DataBatcher', () => {
  test('preserves a UTF-8 character split across an explicit restore flush', () => {
    const batches: string[] = [];
    const {schedule} = createFlushScheduler();
    const batcher = new DataBatcher('session-uid', (data) => batches.push(data), schedule);
    const encoded = Buffer.from('A🧭Z');

    batcher.write(encoded.subarray(0, 3));
    batcher.flush();
    expect(batches).toEqual(['session-uidA']);

    batcher.write(encoded.subarray(3));
    batcher.flush();
    expect(batches).toEqual(['session-uidA', 'session-uid🧭Z']);
  });

  test('empty flush cancels the pending callback and emits nothing', () => {
    const batches: string[] = [];
    const {schedule, scheduled} = createFlushScheduler();
    const batcher = new DataBatcher('session-uid', (data) => batches.push(data), schedule);
    batcher.write(Buffer.from([240]));
    batcher.flush();

    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.cancelled).toBe(true);
    scheduled[0]?.callback();
    expect(batches).toEqual([]);
  });
});

test('decoded UTF-8 bytes stay ordered across arbitrary cuts and flushes', () => {
  const part = fc.record({
    text: fc.string({unit: 'grapheme', maxLength: 32}),
    cut: fc.nat(),
    flush: fc.boolean()
  });
  fc.assert(
    fc.property(fc.array(part, {minLength: 1, maxLength: 24}), (parts) => {
      const batches: string[] = [];
      const batcher = new DataBatcher('uid', (data) => batches.push(data), createFlushScheduler().schedule);
      for (const {text, cut, flush} of parts) {
        const encoded = Buffer.from(`${text}€🧭`);
        const split = cut % (encoded.length + 1);
        batcher.write(encoded.subarray(0, split));
        if (flush) batcher.flush();
        batcher.write(encoded.subarray(split));
      }
      batcher.flush();
      expect(batches.map((batch) => batch.slice(3)).join('')).toBe(parts.map(({text}) => `${text}€🧭`).join(''));
    }),
    {numRuns: fastCheckRunCount()}
  );
}, 30_000);

test('the byte threshold includes decoder carry across flushes and allows single oversized chunks', () => {
  const uid = 'uid';
  const limit = PTY_BATCH_MAX_BYTES - uid.length;
  fc.assert(
    fc.property(fc.integer({min: 1, max: 3}), fc.integer({min: -6, max: 6}), (cut, adjustment) => {
      const batches: string[] = [];
      const batcher = new DataBatcher(uid, (data) => batches.push(data), createFlushScheduler().schedule);
      const compass = Buffer.from('🧭');
      const padding = 'a'.repeat(limit - 4 + adjustment);
      batcher.write(Buffer.concat([Buffer.from('x'), compass.subarray(0, cut)]));
      batcher.flush();
      batcher.write(compass.subarray(cut));
      batcher.write(Buffer.from(padding));
      batcher.flush();
      expect(batches.map((batch) => batch.slice(uid.length)).join('')).toBe(`x🧭${padding}`);
      for (const batch of batches) {
        if (Buffer.byteLength(batch) >= PTY_BATCH_MAX_BYTES) expect(batch === uid + padding).toBe(true);
      }
    }),
    {numRuns: fastCheckRunCount(), examples: [[3, 0]]}
  );
}, 30_000);

test('one final byte completing a four-byte character flushes a nearly full batch', () => {
  const batches: string[] = [];
  const uid = 'uid';
  const batcher = new DataBatcher(uid, (data) => batches.push(data), createFlushScheduler().schedule);
  const padding = 'a'.repeat(PTY_BATCH_MAX_BYTES - uid.length - 2);
  const bytes = Buffer.from(`${padding}🧭`);
  batcher.write(bytes.subarray(0, -1));
  batcher.write(bytes.subarray(-1));
  batcher.flush();
  expect(batches).toEqual([`${uid}${padding}`, `${uid}🧭`]);
});

test('cancelled flushes cannot publish a later batch or disarm its timer', () => {
  const patterns = fc.array(fc.boolean(), {minLength: 1, maxLength: 24});
  fc.assert(
    fc.property(patterns, (flushes) => {
      const {schedule, scheduled} = createFlushScheduler();
      const batches: string[] = [];
      const batcher = new DataBatcher('uid', (data) => batches.push(data), schedule);
      for (const [index, empty] of flushes.entries()) {
        batcher.write(empty ? '' : 'first');
        const stale = scheduled.at(-1);
        batcher.flush();
        expect(stale?.cancelled).toBe(true);
        const count = batches.length;
        batcher.write(String(index));
        const active = scheduled.at(-1);
        stale?.callback();
        expect(batches).toHaveLength(count);
        batcher.flush();
        expect(active?.cancelled).toBe(true);
        expect(batches.at(-1)).toBe('uid' + index);
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
}, 30_000);

test('finish publishes decoder carry once despite cuts, restore flushes and stale callbacks', () => {
  fc.assert(
    fc.property(fc.uint8Array({maxLength: 128}), fc.nat(), (bytes, index) => {
      const cut = index % (bytes.length + 1);
      const {schedule, scheduled} = createFlushScheduler();
      const output: string[] = [];
      const batcher = new DataBatcher('uid', (frame) => output.push(frame.slice(3)), schedule);
      batcher.write(Buffer.from(bytes.slice(0, cut)));
      batcher.flush();
      batcher.write(Buffer.from(bytes.slice(cut)));
      batcher.finish('end');
      batcher.finish('again');
      batcher.write('late');
      batcher.flush();
      for (const timer of scheduled) timer.callback();
      expect(output.join('')).toBe(Buffer.from(bytes).toString('utf8') + 'end');
    }),
    {seed: 359, numRuns: 300}
  );
});

test('a decoded message follows any earlier malformed byte tail', () => {
  const frames: string[] = [];
  const batcher = new DataBatcher('uid', (frame) => frames.push(frame), createFlushScheduler().schedule);
  batcher.write(Buffer.from([240, 159]));
  batcher.write('ready');
  batcher.finish();
  expect(frames).toEqual(['uid�ready']);
});

type StreamPart = {value: Uint8Array | string; flush: boolean};

function expectedStream(parts: readonly StreamPart[]): string {
  // Decode whole byte runs independently of StringDecoder and timer boundaries.
  let text = '';
  let pending: Uint8Array[] = [];
  for (const {value} of parts) {
    if (isString(value)) {
      text += Buffer.concat(pending).toString('utf8') + value;
      pending = [];
    } else {
      pending.push(value);
    }
  }
  return text + Buffer.concat(pending).toString('utf8');
}

test('mixed PTY generations conserve frame charges and never inherit decoder carry', () => {
  const part = fc.record({
    value: fc.oneof(fc.uint8Array({maxLength: 32}), fc.string(), fc.constantFrom('\uD83D', '\uDE00')),
    flush: fc.boolean()
  });
  const generation = fc.array(part, {maxLength: 16});
  fc.assert(
    fc.property(fc.array(generation, {minLength: 2, maxLength: 4}), (generations) => {
      const {schedule, scheduled} = createFlushScheduler();
      const output: string[] = [];
      for (const [index, parts] of generations.entries()) {
        const start = output.length;
        const batcher = new DataBatcher('uid', (frame) => output.push(frame.slice(3)), schedule);
        for (const {value, flush} of parts) {
          batcher.write(isString(value) ? value : Buffer.from(value));
          expect(batcher.dataBytes).toBe(Buffer.byteLength(batcher.data));
          if (flush) batcher.flush();
        }
        const suffix = index + 1 < generations.length ? 'fallback' : '';
        batcher.finish(suffix);
        batcher.finish('duplicate');
        for (const timer of scheduled) timer.callback();
        expect(output.slice(start).join('')).toBe(expectedStream(parts) + suffix);
      }
    }),
    {seed: 359, numRuns: fastCheckRunCount()}
  );
});
