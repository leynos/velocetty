/** @file Demonstrate independent failure of the parser and presentation oracles. */
import {test, expect} from 'bun:test';
import {fingerprint, mismatch} from '../replay/compare';

test('a wrong cell and a stale frame fail independently', () => {
  const state = {lines: [['a', 1]], cursor: [1, 0], columns: 12, rows: 4, buffer: 'normal', scrollback: 0};
  const reference = fingerprint(state, 'current');
  expect(mismatch(reference, fingerprint({...state, lines: [['b', 1]]}, 'current'))).toEqual({
    cells: true,
    picture: false
  });
  expect(mismatch(reference, fingerprint(state, 'stale'))).toEqual({cells: false, picture: true});
});
