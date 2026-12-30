/** @file Prove that the Sixel guard accepts only bounded integer dimensions. */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {protectImages} from '../../lib/utils/sixel-bounds';
import {createGuardState} from '../../lib/utils/sixel-handler-adapter';
import {DEFAULT_SIXEL_LIMITS} from '../../lib/utils/sixel-raster-policy';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const rasterLength = fc.oneof(
  fc.integer({min: -DEFAULT_SIXEL_LIMITS.axis, max: DEFAULT_SIXEL_LIMITS.axis * 2}),
  fc.constantFrom(-0.5, 0.5, 1.5, DEFAULT_SIXEL_LIMITS.axis + 0.5)
);

test('only positive integer dimensions within both axis bounds publish', () => {
  fc.assert(
    fc.property(rasterLength, rasterLength, (width, height) => {
      const actions: string[] = [];
      const handler = {
        _dec: {width, height, release: () => actions.push('release')},
        unhook: (_success: boolean) => {
          actions.push('publish');
          return true;
        }
      };
      const addon = {dispose: () => {}, _handlers: new Map([['sixel', handler]])};
      expect(protectImages(addon, {state: createGuardState(), report: () => {}})).toEqual({status: 'guarded'});

      handler.unhook(true);
      const validAxes =
        Number.isInteger(width) &&
        width > 0 &&
        width <= DEFAULT_SIXEL_LIMITS.axis &&
        Number.isInteger(height) &&
        height > 0 &&
        height <= DEFAULT_SIXEL_LIMITS.axis;
      expect(actions).toEqual(validAxes ? ['publish'] : ['release']);
    }),
    {numRuns: fastCheckRunCount(), seed: 237}
  );
});
