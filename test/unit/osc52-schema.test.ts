/** @file Verify the generated OSC 52 mode enum through the runtime configuration validator. */
import {expect, test} from 'bun:test';
import {validateConfigOptions} from '../../app/config/json5-config';

const profile = (osc52: string) => ({profiles: [{name: 'work', config: {osc52}}]});

for (const osc52 of ['off', 'write', 'ask']) {
  test(`configuration accepts OSC 52 mode ${osc52} at the root and in a profile`, () => {
    expect(validateConfigOptions({osc52})).toEqual([]);
    expect(validateConfigOptions(profile(osc52))).toEqual([]);
  });
}

test('an unsupported OSC 52 mode identifies the invalid root or profile field', () => {
  expect(validateConfigOptions({osc52: 'always'}).map(({path}) => path)).toEqual(['/config/osc52']);
  expect(validateConfigOptions(profile('always')).map(({path}) => path)).toEqual(['/config/profiles/0/config/osc52']);
});
