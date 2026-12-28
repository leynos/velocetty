/** @file Binary protocol invariants for the opt-in terminal host. */
import {expect, test} from 'bun:test';
import {decode, encode, maxPayload} from '../browser-terminal/service/protocol';

test('open carries big-endian geometry in the correct session', () => {
  const frame = {type: 'open', session: 'B', size: {cols: 500, rows: 250}} as const;
  const bytes = encode(frame);
  expect([...bytes]).toEqual([1, 1, 66, 1, 244, 0, 250]);
  expect(decode('B', bytes)).toEqual(frame);
  expect(() => decode('A', bytes)).toThrow();
});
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
