/** @file Apply renderer, presentation and cell checks after persisting the rate evidence. */
import {requireRendererMatch, requiresStrictComparison, type Renderer, type Revision} from '../filmstrip';
import {checkAtomic, type Reference} from './delivery';
import {checkState} from './check';
import type {RecapState} from './measure';
import type {Frame} from './frames';

type Result = {
  backend: Renderer;
  wrapped: boolean;
  delivered: {missing: number[]; partial: number[]};
  measured: {states: RecapState[]};
};

function verifyDelivery(delivered: Result['delivered'], last: number, strict: boolean) {
  if (delivered.missing.includes(last)) throw new Error('Final frame missing from delivery');
  if (strict && delivered.partial.length > 0) throw new Error('Exposed a partial synchronized frame during playback');
}

/** Example: a matching final frame cannot excuse a previous exposed split paint on 6.0. */
export function verify(
  {actual, revision}: {actual: Renderer; revision: Revision},
  result: Result,
  fixture: readonly Frame[]
) {
  const {backend, wrapped, delivered, measured} = result;
  const strict = requiresStrictComparison(revision);
  requireRendererMatch(actual, backend);
  if (!wrapped) throw new Error('Wrap not restored');
  verifyDelivery(delivered, fixture.length - 1, strict);
  for (const [index, frame] of fixture.entries()) checkState(frame, measured.states[index], strict);
}

/** Example: reject indistinguishable split-paint controls after all evidence is safe. */
export function verifyReferences(pictures: readonly Reference[], strict: boolean) {
  for (const {before, partial, after, control} of pictures) {
    checkAtomic(before, partial, after, strict);
    if (control === after || control === before) throw new Error('Indistinguishable split paint control');
  }
}
