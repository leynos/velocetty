/**
 * @file Check the order of soak verification independently of wall time.
 * The runner uses soakCycle to separate the first delivery from resets. These tests also check the writer locale boundary.
 */
import {expect, test} from 'bun:test';
import {soakCycle} from '../replay/soak';
import {parseLocale} from '../replay/writer-locale';

test('each cycle verifies the full schedule and final sentinel before measurement', async () => {
  const calls: string[] = [];
  const cycle = soakCycle({
    reset: async () => {
      calls.push('reset');
    },
    capture: async () => ['first', 'last'],
    verify: (samples) => {
      calls.push(samples.join('-'));
    },
    sentinel: (last) => {
      calls.push(last);
    },
    measure: async (_samples, _last, elapsed) => {
      calls.push('measure');
      return elapsed;
    }
  });
  expect(await cycle(() => 1)).toBe(1);
  expect(await cycle(() => 2)).toBe(2);
  expect(calls).toEqual(['first-last', 'last', 'measure', 'reset', 'first-last', 'last', 'measure']);
});

test('writer locale replies require three non-empty strings', () => {
  const locale = {LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C'};
  expect(parseLocale(JSON.stringify(locale))).toEqual(locale);
  for (const invalid of [null, {}, {...locale, LC_ALL: 0}, {...locale, LANG: ''}]) {
    expect(() => parseLocale(JSON.stringify(invalid))).toThrow('Writer locale');
  }
});
