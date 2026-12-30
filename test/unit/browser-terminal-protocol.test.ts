/** @file Binary protocol invariants for the opt-in terminal host. */
import {expect, test} from 'bun:test';
import {decode, encode, maxPayload} from '../browser-terminal/service/protocol';

for (const [frame, wire] of [
  [{type: 'open', session: 'B', size: {cols: 500, rows: 250}}, [1, 1, 66, 1, 244, 0, 250]],
  [{type: 'input', session: 'A', bytes: Uint8Array.of(97)}, [1, 2, 65, 97]],
  [{type: 'resize', session: 'B', size: {cols: 97, rows: 31}}, [1, 3, 66, 0, 97, 0, 31]],
  [{type: 'credit', session: 'A', bytes: 65_536}, [1, 4, 65, 0, 1, 0, 0]],
  [{type: 'close', session: 'B'}, [1, 5, 66]],
  [{type: 'data', session: 'A', bytes: Uint8Array.of(195, 169)}, [1, 6, 65, 195, 169]],
  [{type: 'exit', session: 'B', code: 7}, [1, 7, 66, 0, 0, 0, 7]]
] as const) {
  test(`version 1 ${frame.type} preserves the exact wire representation and session`, () => {
    const bytes = Uint8Array.from(wire);
    expect(encode(frame)).toEqual(bytes);
    expect(decode(frame.session, bytes)).toEqual(frame);
    expect(() => decode(frame.session === 'A' ? 'B' : 'A', bytes)).toThrow();
  });
}

test('reject invalid protocol, geometry, lengths and control codes', () => {
  for (const frame of [
    [2, 5, 65],
    [1, 1, 65, 0, 0, 0, 1],
    [1, 3, 65, 1, 245, 0, 1],
    [1, 4, 65, 0],
    [1, 5, 65, 0],
    [1, 6, 65],
    [1, 8, 65, 0, 0, 0, 0]
  ]) {
    expect(() => decode('A', Uint8Array.from(frame))).toThrow();
  }
  expect(() => encode({type: 'input', session: 'A', bytes: new Uint8Array(maxPayload + 1)})).toThrow();
});

for (const [code, type] of [
  [2, 'input'],
  [6, 'data']
] as const) {
  test(`decoder enforces the inbound ${type} payload limit independently of the encoder`, () => {
    const packet = new Uint8Array(3 + maxPayload + 1);
    packet.set([1, code, 65]);
    expect(decode('A', packet.subarray(0, -1))).toEqual({type, session: 'A', bytes: new Uint8Array(maxPayload)});
    expect(() => decode('A', packet)).toThrow('Payload size');
  });
}

for (const [code, type] of [
  [1, 'open'],
  [3, 'resize']
] as const) {
  test(`decoder accepts exactly 1 through 250 rows on ${type}`, () => {
    const frame = (rows: number) => Uint8Array.of(1, code, 65, 0, 80, 0, rows);
    for (const rows of [1, 250]) expect(decode('A', frame(rows))).toEqual({type, session: 'A', size: {cols: 80, rows}});
    for (const rows of [0, 251]) expect(() => decode('A', frame(rows))).toThrow('Row range');
  });
}
