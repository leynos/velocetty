/** @file Check production and parser counters against an independent BigInt oracle. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {SessionOutputFlow} from '../../app/session-output-flow';
import {SessionOutputChannel} from '../../app/session-output-channel';
import {OutputParserProgress} from '../../lib/utils/output-parser-progress';

const limit = Number.MAX_SAFE_INTEGER;
const increment = fc.integer({min: 1, max: 32});
test('cumulative source offsets remain exact or close before rounding', () => {
  fc.assert(
    fc.property(
      fc.array(increment, {minLength: 2, maxLength: 40}),
      fc.integer({min: 0, max: 100}),
      (events, headroom) => {
        const flow = new SessionOutputFlow(() => {});
        const parser = new OutputParserProgress(() => {});
        let expected = BigInt(limit - headroom);
        flow.recordProduced(Number(expected));
        parser.recordReceivedBytes(Number(expected));
        for (const bytes of events) {
          const next = expected + BigInt(bytes);
          if (next > BigInt(limit)) {
            expect(flow.recordProduced(bytes)).toBe(Number(expected));
            expect(() => parser.recordReceivedBytes(bytes)).toThrow(RangeError);
            expect(parser.received).toBe(Number(expected));
            expect(flow.acknowledge(Number(expected))).toBe(false);
            expect(flow.recordProduced(1)).toBe(Number(expected));
            break;
          }
          expected = next;
          expect(flow.recordProduced(bytes)).toBe(Number(expected));
          expect(parser.recordReceivedBytes(bytes)).toBe(Number(expected));
        }
      }
    ),
    {seed: 358, numRuns: 250}
  );
});

test('overflow during restore cancels the barrier without affecting a peer', () => {
  const seen: number[] = [];
  const ports = {
    setPaused: () => {},
    emitBarrier: (_token: number, bytes: number) => seen.push(bytes),
    reportTransition: () => {}
  };
  const channel = new SessionOutputChannel({
    ...ports,
    flush: () => {
      channel.recordProduced(1);
    }
  });
  const peer = new SessionOutputChannel({...ports, flush: () => {}});
  expect(channel.recordProduced(limit)).toBe(true);
  expect(channel.restore(1)).toBe(false);
  expect(peer.recordProduced(3)).toBe(true);
  expect(peer.restore(2)).toBe(true);
  expect(seen).toEqual([3]);
});

test('refused parser completions never schedule acknowledgements', () => {
  const callbacks: Array<() => void> = [];
  const parser = new OutputParserProgress((callback) => callbacks.push(callback));
  parser.recordReceivedBytes(5);
  for (const bytes of [-1, 1.5, 6, Infinity, Number.NaN]) parser.complete(bytes, () => {});
  expect(callbacks).toHaveLength(0);
  parser.complete(4, () => {});
  parser.complete(3, () => {});
  expect(parser.completed).toBe(4);
  expect(callbacks).toHaveLength(1);
});

test('generated channel histories conserve credits across restore, close and replacement', () => {
  const event = fc.constantFrom('write', 'drain', 'stale', 'future', 'restore', 'close', 'replace', 'limit');
  fc.assert(
    fc.property(fc.array(event, {minLength: 8, maxLength: 50}), (events) => {
      let produced = 0n;
      let acknowledged = 0n;
      let open = true;
      let paused = false;
      const transitions: boolean[] = [];
      const fences: number[] = [];
      const create = () =>
        new SessionOutputChannel({
          setPaused: (value) => transitions.push(value),
          flush: () => {},
          emitBarrier: (_, bytes) => fences.push(bytes),
          reportTransition: () => {}
        });
      let channel = create();
      for (const action of events) {
        const previous: boolean = paused;
        if (action === 'replace' || action === 'close') {
          channel.close();
          open = action === 'replace';
          if (open) {
            channel = create();
            produced = 0n;
            acknowledged = 0n;
            paused = false;
          }
          continue;
        }
        if (action === 'restore') {
          expect(channel.restore(1)).toBe(open);
          if (open) expect(fences.pop()).toBe(Number(produced));
        } else if (action === 'write' || action === 'limit') {
          const bytes = action === 'write' ? 262_144n : BigInt(limit);
          open = open && produced + bytes <= BigInt(limit);
          expect(channel.recordProduced(Number(bytes))).toBe(open);
          if (open) produced += bytes;
        } else {
          const target = {drain: produced, future: produced + 1n, stale: acknowledged - 1n}[action];
          const valid = open && target >= acknowledged && target <= produced;
          expect(channel.acknowledge(Number(target))).toBe(valid);
          if (valid) acknowledged = target;
        }
        const pending = produced - acknowledged;
        if (open) paused = paused ? pending > 131_072n : pending >= 524_288n;
        if (paused !== previous) expect(transitions.pop()).toBe(paused);
        expect(transitions).toHaveLength(0);
        expect(fences).toHaveLength(0);
      }
    }),
    {seed: 3581, numRuns: 250}
  );
});
