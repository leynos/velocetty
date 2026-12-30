/** @file Compare archived tab title controls with the original crop and its recorded edge strengths. */
import {isDeepStrictEqual} from 'node:util';
import type {z} from 'zod';
import {edgeStrength} from '../chrome-raster';
import {changedPixels, type Pixels} from '../raster';
import type {ReadPixels} from './control-audit';
import type {chrome} from './observation';

type Title = z.infer<typeof chrome>['title'];
function checkDamage(reference: Pixels, damaged: Pixels, claim: Title['blur'], tolerance: number, minimum: number) {
  const changed = changedPixels(reference, damaged);
  const strength = edgeStrength(damaged);
  const actual = {changed, strength, accepted: changed <= tolerance && strength >= minimum};
  if (!isDeepStrictEqual(actual, claim)) throw new Error('Title control differs from the archived pixels');
}

/** Example: auditTitle(read, title) rejects an unchanged or incorrectly labelled blur. */
export async function auditTitle(read: ReadPixels, title: Pick<Title, 'edges' | 'blur' | 'enlarged' | 'tolerance'>) {
  const reference = await read('title.png');
  const minimum = Math.min(...title.edges);
  if (edgeStrength(reference) !== title.edges[0] || title.blur.strength >= minimum)
    throw new Error('Unexpected title edge strength');
  checkDamage(reference, await read('blurred-title.png'), title.blur, title.tolerance, minimum);
  if (title.enlarged)
    checkDamage(reference, await read('enlarged-title.png'), title.enlarged, title.tolerance, minimum);
}
