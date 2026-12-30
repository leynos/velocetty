/**
 * @file Check the cursor and width fixtures against revision-specific changes.
 * Synthetic mutations exercise width-policy.ts and the screen and animation comparators.
 * The packaged measurement path runs separately in capabilities.e2e.test.ts.
 */
import {collectCheckpoints, expectedScreens, verifyScreens} from '../replay/pty-screens';
import samples from '../replay/width-samples.json';
import {expect, test} from 'bun:test';
import widths from '../replay/widths-5.3.json';
import baseline from '../replay/cursor-5.3.json';
import {frames, verifyFrames} from '../replay/vt-frames';
import {verifyCursor, verifySamples, verifyWidths} from '../replay/width-policy';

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
  const expected = frames.map(({bytes: _bytes, ...observation}) => observation);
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

test('the comparison rejects missing insertion, lost wrap and unexpected combining cells', () => {
  const observed = expectedScreens('5.3');
  verifyScreens('5.3', observed);
  for (const [key, rows] of Object.entries({
    '960-insert': [],
    '120-wrap': observed['120-wrap'].map((row) => ({...row, wrapped: false})),
    '0-isolated': expectedScreens('5.5')['0-isolated']
  })) {
    expect(() => verifyScreens('5.3', {...observed, [key]: rows})).toThrow();
  }
});

test('every checkpoint holds the terminal until the screen is read', async () => {
  const events: string[] = [];
  const screens = await collectCheckpoints({
    wait: async (key) => {
      events.push(`wait ${key}`);
    },
    read: async () => {
      events.push('read');
      return [];
    },
    acknowledge: async (key) => {
      events.push(`ack ${key}`);
    }
  });
  const keys = [0, 120, 960].flatMap((rate) => Object.keys(baseline).map((name) => `${rate}-${name}`));
  expect(keys).toHaveLength(60);
  expect(Object.keys(screens)).toEqual(keys);
  expect(events).toEqual(keys.flatMap((key) => [`wait ${key}`, 'read', `ack ${key}`]));
});

test('a failed read leaves the checkpoint unacknowledged', async () => {
  const acknowledgements: string[] = [];
  await expect(
    collectCheckpoints({
      wait: async () => {},
      read: async () => {
        throw new Error('lost grid');
      },
      acknowledge: async (key) => {
        acknowledgements.push(key);
      }
    })
  ).rejects.toThrow('lost grid');
  expect(acknowledgements).toEqual([]);
});

test('a different successful sample cannot hide behind the same totals', () => {
  const observations = samples.map(([category, input, width, original]) => [category, input, width, original, 0]);
  verifySamples('5.3', observations);
  expect(() => verifySamples('5.5', observations)).toThrow();
  const flag = observations.find(([category]) => category === 'ri');
  if (!flag) throw new Error('Expected a regional indicator sample');
  flag[1] = '🇬🇧';
  expect(() => verifySamples('5.3', observations)).toThrow();
});

test('the VS16 fixture pins plain controls and the comparator rejects cumulative advances', () => {
  const controls = samples.filter(([category]) => category === 'vs16n');
  expect(controls.map(([, input]) => input).join('')).toBe('#*0123456789');
  for (const control of controls) expect(control.slice(2)).toEqual([1, 1, 1]);
  let column = 0;
  const cumulative = samples.map(([category, input, width, original]) => {
    if (category === 'vs16n') column += 1;
    return [category, input, width, category === 'vs16n' ? column : original, 0];
  });
  expect(() => verifySamples('5.3', cumulative)).toThrow();
});
