/** @file Seed a cursor difference and ensure the exception stays revision-specific. */
import {expect, test} from 'bun:test';
import baseline from '../replay/cursor-5.3.json';
import {verifyCursor} from '../replay/width-policy';

test('only measured scoped revisions allow the colour boundary change', () => {
  const results = {'0': baseline, '120': baseline, '960': baseline};
  verifyCursor('5.3', results);
  const scoped = {...baseline, isolated: [1, 3]};
  verifyCursor('6.0', {'0': scoped, '120': scoped, '960': scoped});
  expect(() => verifyCursor('6.0', results)).toThrow();
  expect(() => verifyCursor('5.5', results)).toThrow();
  expect(() => verifyCursor('5.3', {...results, '120': {...baseline, wrap: [1, 1]}})).toThrow();
  expect(() => verifyCursor('6', results)).toThrow();
});
