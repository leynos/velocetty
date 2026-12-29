/**
 * @file Generate single-field changes to the width-samples.json observations.
 * The property checks verifySamples in width-policy.ts across all three revisions,
 * including inputs that ucs-detect omits from its list of failures.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import samples from '../replay/width-samples.json';
import {verifySamples} from '../replay/width-policy';

test('every sample field is significant, including successful measurements', () => {
  const original = samples.map(([category, input, width, advance]) => [category, input, width, advance, 0]);
  const scoped = samples.map(([category, input, width, , advance]) => [category, input, width, advance, 0]);
  expect(original).toHaveLength(101);
  verifySamples('5.3', original);
  verifySamples('5.5', scoped);
  verifySamples('6.0', scoped);
  fc.assert(
    fc.property(fc.integer({min: 0, max: original.length - 1}), fc.integer({min: 0, max: 4}), (row, field) => {
      for (const revision of ['5.3', '5.5', '6.0']) {
        const baseline = revision === '5.3' ? original : scoped;
        const observation = [...baseline[row]];
        const value = observation[field];
        observation[field] = field >= 2 ? Number(value) + 1 : `${value}!`;
        expect(() => verifySamples(revision, baseline.with(row, observation))).toThrow();
      }
    }),
    {seed: 353_101, numRuns: fastCheckRunCount()}
  );
});
