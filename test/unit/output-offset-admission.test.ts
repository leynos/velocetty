/** @file Check production and parser counters against an independent BigInt oracle. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {SessionOutputFlow} from '../../app/session-output-flow';
import {SessionOutputChannel} from '../../app/session-output-channel';
import {OutputParserProgress} from '../../lib/utils/output-parser-progress';

const limit = Number.MAX_SAFE_INTEGER;
const increment = fc.integer({min: 1, max: 32});
const accepted = (total: number) => ({kind: 'accepted', total}) as const;
test('producer and parser admit the same initial byte prefixes', () => {
  const validOffsets = [0, 1, limit];
  const offsets = [...validOffsets, -1, 1.5, limit + 1, Number.NaN, Number.POSITIVE_INFINITY];
  for (const total of offsets) {
    for (const prefix of offsets) {
      const flow = () => new SessionOutputFlow(() => {}, undefined, {producedBytes: total, acknowledgedBytes: prefix});
      const parser = () => new OutputParserProgress(undefined, {receivedBytes: total, completedBytes: prefix});
      const validPair = [total, prefix].every((offset) => validOffsets.includes(offset));
      if (validPair && prefix <= total) {
        expect(flow).not.toThrow();
        expect(parser).not.toThrow();
      } else {
        expect(flow).toThrow(RangeError);
        expect(parser).toThrow(RangeError);
      }
    }
  }
});

test('cumulative source offsets remain exact or close before rounding', () => {
  fc.assert(
    fc.property(
      fc.array(increment, {minLength: 2, maxLength: 40}),
      fc.integer({min: 0, max: 100}),
      (events, headroom) => {
        const flow = new SessionOutputFlow(() => {});
        const parser = new OutputParserProgress(() => {});
        let expected = BigInt(limit - headroom);
        expect(flow.recordProduced(Number(expected))).toEqual(accepted(Number(expected)));
        expect(parser.recordReceivedBytes(Number(expected))).toEqual(accepted(Number(expected)));
        for (const bytes of events) {
          const next = expected + BigInt(bytes);
          if (next > BigInt(limit)) {
            expect(flow.recordProduced(bytes)).toEqual({kind: 'refused', reason: 'exhausted', total: Number(expected)});
            expect(parser.recordReceivedBytes(bytes)).toEqual({
              kind: 'refused',
              reason: 'exhausted',
              total: Number(expected)
            });
            expect(parser.received).toBe(Number(expected));
            expect(flow.acknowledge(Number(expected))).toBe(false);
            expect(flow.recordProduced(1)).toEqual({kind: 'refused', reason: 'closed', total: Number(expected)});
            break;
          }
          expected = next;
          expect(flow.recordProduced(bytes)).toEqual(accepted(Number(expected)));
          expect(parser.recordReceivedBytes(bytes)).toEqual(accepted(Number(expected)));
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
  expect(channel.recordProduced(limit)).toEqual(accepted(limit));
  expect(channel.restore(1)).toBe(false);
  expect(peer.recordProduced(3)).toEqual(accepted(3));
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

function channelOracle() {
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

  function reset(replace: boolean) {
    channel.close();
    open = replace;
    if (!open) return;
    channel = create();
    produced = 0n;
    acknowledged = 0n;
    paused = false;
  }

  function restore() {
    expect(channel.restore(1)).toBe(open);
    if (open) expect(fences.pop()).toBe(Number(produced));
  }

  function write(bytes: bigint) {
    open = open && produced + bytes <= BigInt(limit);
    const decision = channel.recordProduced(Number(bytes));
    expect(decision.kind === 'accepted').toBe(open);
    if (open) expect(decision).toEqual(accepted(Number(produced + bytes)));
    if (open) produced += bytes;
  }

  function ack(target: bigint) {
    const valid = open && target >= acknowledged && target <= produced;
    expect(channel.acknowledge(Number(target))).toBe(valid);
    if (valid) acknowledged = target;
  }

  const actions = {
    restore,
    close: () => reset(false),
    replace: () => reset(true),
    write: () => write(262_144n),
    limit: () => write(BigInt(limit)),
    drain: () => ack(produced),
    future: () => ack(produced + 1n),
    stale: () => ack(acknowledged - 1n)
  };

  return (action: keyof typeof actions) => {
    actions[action]();
    const previous = paused;
    const pending = produced - acknowledged;
    if (open) paused = paused ? pending > 131_072n : pending >= 524_288n;
    if (paused !== previous) expect(transitions.pop()).toBe(paused);
    expect(transitions).toHaveLength(0);
    expect(fences).toHaveLength(0);
  };
}

test('generated channel histories conserve credits across restore, close and replacement', () => {
  const event = fc.constantFrom('write', 'drain', 'stale', 'future', 'restore', 'close', 'replace', 'limit');
  fc.assert(
    fc.property(fc.array(event, {minLength: 8, maxLength: 50}), (events) => {
      const step = channelOracle();
      for (const action of events) step(action);
    }),
    {seed: 3581, numRuns: 250}
  );
});
