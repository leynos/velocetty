/** @file Compare observed DSR responses with the pinned Unicode 11 fixture. */
import assert from 'node:assert/strict';
import baseline from './cursor-5.3.json';

/** Example: 5.5 counts U+0600 as a column across a colour boundary. */
export function verifyCursor(revision: string, observed: unknown) {
  if (revision !== '5.3' && revision !== '5.5') throw new Error('Unclassified revision');
  const expectations = revision === '5.3' ? baseline : {...baseline, isolated: [1, 3]};
  assert.deepEqual(observed, {'0': expectations, '120': expectations, '960': expectations});
}
