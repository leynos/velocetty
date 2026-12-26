/** @file Verify atlas workload determinism and independent negative controls. */
import {expect, test} from 'bun:test';
import {glyphPage, verifyReturn} from '../replay/glyphs';

test('pressure pages vary colours without overwriting the stationary first row', () => {
  const reference = glyphPage(0);
  expect(glyphPage(1)).not.toEqual(reference);
  expect(glyphPage(0)).toEqual(reference);
  expect(reference.startsWith('\x1B[2;1H')).toBe(true);
  expect(reference.endsWith('\x1B[18;1HEND')).toBe(true);
});
test('reject stale pictures independently of cursor drift', () => {
  expect(() => verifyReturn('first', 'stale', [3, 17])).toThrow('Returning page');
  expect(() => verifyReturn('first', 'first', [4, 17])).toThrow('sentinel');
  verifyReturn('first', 'first', [3, 17]);
});
