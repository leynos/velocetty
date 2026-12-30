/** @file Compare archived tab title controls with the original crop and its recorded edge strengths. */
import {isDeepStrictEqual} from 'node:util';
import type {z} from 'zod';
import {checkTitleCalibration, edgeStrength} from '../chrome-raster';
import {changedPixels, type Pixels} from '../raster';
import type {ReadPixels} from './control-audit';
import type {chrome} from './observation';

type Title = z.infer<typeof chrome>['title'];
type DamageSample = Readonly<{pixels: Pixels; claim: Title['blur']}>;
type DamageLimits = Readonly<{tolerance: number; minimum: number}>;

function checkDamage(reference: Pixels, sample: DamageSample, limits: DamageLimits) {
  const changed = changedPixels(reference, sample.pixels);
  const strength = edgeStrength(sample.pixels);
  const actual = {changed, strength, accepted: changed <= limits.tolerance && strength >= limits.minimum};
  if (!isDeepStrictEqual(actual, sample.claim)) throw new Error('Title control differs from the archived pixels');
}

/** Example: auditTitle(read, title, pinned) rejects an unchanged or incorrectly labelled blur. */
export async function auditTitle(
  read: ReadPixels,
  title: Pick<Title, 'edges' | 'blur' | 'enlarged' | 'tolerance'>,
  pinned: Pixels
) {
  const reference = await read('title.png');
  checkTitleCalibration(reference, title.tolerance, pinned);
  const minimum = Math.min(...title.edges);
  if (edgeStrength(reference) !== title.edges[0] || title.blur.strength >= minimum)
    throw new Error('Unexpected title edge strength');
  const limits = {tolerance: title.tolerance, minimum};
  checkDamage(reference, {pixels: await read('blurred-title.png'), claim: title.blur}, limits);
  if (title.enlarged) checkDamage(reference, {pixels: await read('enlarged-title.png'), claim: title.enlarged}, limits);
}
