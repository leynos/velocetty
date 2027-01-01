/** @file Pure byte counts and acknowledgement offset boundary tests. */
import {expect, test} from 'bun:test';
import {utf8ByteLength} from '@shared/utf8-byte-length';
import {admitCompletion, isSafeOffset} from '@shared/offset-policy';
import {isOutputByteOffset} from '../../lib/utils/output-byte-offset';

test('byte counts agree with the transport for UTF-8 and lone surrogates', () => {
  for (const text of ['', 'ascii', 'é', '漢字', '😀', '\uD83D', '\uDE00', 'é😀\x1B[0m']) {
    expect(utf8ByteLength(text)).toBe(Buffer.byteLength(text, 'utf8'));
  }
});

test('accepts only safe non-negative plugin byte offsets', () => {
  for (const value of [-1, 0.1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '12', null, undefined]) {
    expect(isOutputByteOffset(value)).toBe(false);
  }
  for (const value of [0, 12, Number.MAX_SAFE_INTEGER]) expect(isOutputByteOffset(value)).toBe(true);
});

test('shared offset policy owns the safe integer boundary', () => {
  for (const value of [-1, 0.1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(isSafeOffset(value)).toBe(false);
  }
  for (const value of [0, 12, Number.MAX_SAFE_INTEGER]) expect(isSafeOffset(value)).toBe(true);
});

test('completion admits each proposal within the inclusive receive window exactly', () => {
  for (const proposed of [2, 3, 4, 5]) {
    expect(admitCompletion(2, 5, proposed)).toBe(proposed);
  }
  for (const proposed of [1, 6]) {
    expect(admitCompletion(2, 5, proposed)).toBe(2);
  }
});
