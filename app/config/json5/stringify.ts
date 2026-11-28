/**
 * @file Deterministic JSON5 serialization for generated configuration text.
 *
 * Keys are sorted and indented with two spaces, so the same value always
 * produces the same text; the edit core and the import path both rely on that
 * to keep written files stable and diffs small.
 */
import JSON5 from 'json5';

import {isJsonObject} from '../../utils/runtime-guards';

import type {JsonValue} from '@shared/types/json';

/**
 * Copies `value` with every object's keys in lexicographic order.
 *
 * @param value - The value to copy.
 * @returns The same value with sorted object keys.
 *
 * @example
 * ```ts
 * sortKeys({b: 1, a: 2}); // {a: 2, b: 1}
 * ```
 */
export const sortKeys = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeys(item));
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
        .map(([key, item]) => [key, sortKeys(item)])
    );
  }
  return value;
};

/**
 * Serializes a value as deterministic JSON5 text with a trailing newline.
 *
 * @param value - The value to serialize.
 * @returns The JSON5 text, key-sorted and two-space indented.
 *
 * @example
 * ```ts
 * stringifyJson5({b: 1, a: 2}); // '{\n  "a": 2,\n  "b": 1\n}\n'
 * ```
 */
export const stringifyJson5 = (value: JsonValue): string => `${JSON5.stringify(sortKeys(value), null, 2)}\n`;
