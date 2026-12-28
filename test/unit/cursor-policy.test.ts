/** @file Seed a cursor difference and ensure the exception stays revision-specific. */
import {expect, test} from 'bun:test';
import baseline from '../replay/cursor-5.3.json';
import {frames, verifyFrames} from '../replay/vt-frames';
import {verifyCursor, verifyWidths} from '../replay/width-policy';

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

test('a lost erase changes the cells even if the cursor report is unchanged', () => {
  const expected = frames.map(({name, rows}) => ({name, rows}));
  const observations = {'0': expected, '120': structuredClone(expected), '960': expected};
  verifyFrames(observations);
  const erased = observations['120'].find(({name}) => name === 'erase');
  if (!erased) throw new Error('Missing erase checkpoint');
  erased.rows = ['A──>B'];
  expect(() => verifyFrames(observations)).toThrow();
});

const sample = (n_total: number, n_errors: number, version = '18.0.0') => ({[version]: {n_total, n_errors}});

test('width checks reject incomplete samples and unexpected narrow discrepancies', () => {
  const report = {
    width: 80,
    height: 24,
    ucs_detect_version: '2.3.13',
    wcwidth_version: '0.9.6',
    test_results: {
      emoji_vs15_results: sample(12, 12, '9.0.0'),
      emoji_vs16_results: sample(24, 23, '9.0.0'),
      emoji_zwj_results: sample(12, 10),
      narrow_results: sample(12, 5),
      ri_results: sample(12, 0),
      unicode_wide_results: sample(12, 11)
    }
  };
  verifyWidths('5.3', report);
  expect(() => verifyWidths('5.5', report)).toThrow();
  expect(() => verifyWidths('6.0', {...report, test_results: {}})).toThrow();
});
