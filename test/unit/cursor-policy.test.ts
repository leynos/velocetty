/** @file Seed a cursor difference and ensure the exception stays revision-specific. */
import {expect, test} from 'bun:test';
import baseline from '../replay/cursor-5.3.json';
import {verifyCursor} from '../replay/width-policy';

test('only the scoped revision allows the colour boundary change', () => {
  const results = {'0': baseline, '120': baseline, '960': baseline};
  verifyCursor('5.3', results);
  expect(() => verifyCursor('5.5', results)).toThrow();
  expect(() => verifyCursor('5.3', {...results, '120': {...baseline, wrap: [1, 1]}})).toThrow();
  expect(() => verifyCursor('6', results)).toThrow();
});
