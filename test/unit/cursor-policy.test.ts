/** @file Seed a cursor difference and ensure the exception stays revision-specific. */
import {expect, test} from 'bun:test';
import widths from '../replay/widths-5.3.json';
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
  const expected = frames.map(({name, rows, cells}) => (cells ? {name, rows, cells} : {name, rows}));
  const observations = {'0': expected, '120': structuredClone(expected), '960': expected};
  verifyFrames(observations);
  const erased = observations['120'].find(({name}) => name === 'erase');
  if (!erased) throw new Error('Missing erase checkpoint');
  erased.rows = ['A──>B'];
  expect(() => verifyFrames(observations)).toThrow();
});

test('width checks reject incomplete samples and unexpected narrow discrepancies', () => {
  const report = {
    width: 80,
    height: 24,
    ucs_detect_version: '2.3.13',
    wcwidth_version: '0.9.6',
    test_results: structuredClone(widths)
  };
  verifyWidths('5.3', report);
  expect(() => verifyWidths('5.5', report)).toThrow();
  expect(() => verifyWidths('unknown', report)).toThrow();
  const narrow = report.test_results.narrow_results['18.0.0'];
  narrow.failed_codepoints[0].wchar = 'unexpected';
  expect(() => verifyWidths('5.3', report)).toThrow();
  narrow.failed_codepoints = [];
  narrow.n_errors = 0;
  narrow.pct_success = 100;
  verifyWidths('6.0', report);
  verifyWidths('5.5', report);
  report.test_results.sri_results['18.0.0'].failed_codepoints[0].measured_by_terminal++;
  expect(() => verifyWidths('6.0', report)).toThrow();
  expect(() => verifyWidths('6.0', {...report, test_results: {}})).toThrow();
});

import {expectedScreens} from '../replay/pty-screens';

test('live screens detect missing insertion, lost wrap and unexpected combining cells', () => {
  const expected = expectedScreens('5.3');
  expect(expected['960-insert'][0].cells).toEqual([
    [0, 'a', 1],
    [1, 'b', 1],
    [4, 'C', 1],
    [5, 'D', 1]
  ]);
  expect(expected['120-wrap'][1].wrapped).toBe(true);
  expect(expected['0-isolated']).not.toEqual(expectedScreens('5.5')['0-isolated']);
});
