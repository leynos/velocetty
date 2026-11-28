/**
 * @file The canonical serializer's key and array order.
 *
 * The writer compares a reparsed value with the requested one after
 * canonicalization, so this suite pins the two properties that comparison
 * relies on: object keys are sorted, and array order is preserved.
 */
import {expect, test} from 'bun:test';

import {sortKeys, stringifyJson5} from '../../app/config/json5/stringify';

test('sortKeys sorts object keys at every depth', () => {
  expect(sortKeys({b: 1, a: {d: 2, c: 3}})).toEqual({a: {c: 3, d: 2}, b: 1});
});

test('sortKeys keeps array order, so a reordered array is still different', () => {
  expect(sortKeys([{b: 1, a: 2}, 3])).toEqual([{a: 2, b: 1}, 3]);
  expect(JSON.stringify(sortKeys([2, 1]))).not.toBe(JSON.stringify(sortKeys([1, 2])));
});

test('stringifyJson5 is deterministic and ends with one newline', () => {
  expect(stringifyJson5({b: 1, a: 2})).toBe('{\n  a: 2,\n  b: 1,\n}\n');
  expect(stringifyJson5({a: 2, b: 1})).toBe(stringifyJson5({b: 1, a: 2}));
});
