/** @file A premature wrap must fail even when the text still matches. */
import {expect, test} from 'bun:test';
import assert from 'node:assert/strict';
import {borderTrace} from '../replay/border';

test('a premature scroll is rejected at the margin checkpoint', () => {
  const [margin, printed] = borderTrace({cols: 80, rows: 24, region: false, wrap: true, action: 'print'});
  expect(margin.expected).toEqual({x: 80, y: 23, base: 0, wrapped: false, marker: 22, guards: []});
  expect(printed.expected).toEqual({x: 1, y: 23, base: 1, wrapped: true, marker: 21, guards: []});
  expect(() => assert.deepEqual({...margin.expected, base: 1}, margin.expected)).toThrow();
});
