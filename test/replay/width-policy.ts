/** @file Compare observed DSR responses with the pinned Unicode 11 fixture. */
import {z} from 'zod';
import assert from 'node:assert/strict';
import baseline from './cursor-5.3.json';

/** Example: 5.5 and 6.0 count U+0600 as a column across a colour boundary. */
export function verifyCursor(revision: string, observed: unknown) {
  if (!['5.3', '5.5', '6.0'].includes(revision)) throw new Error('Unclassified revision');
  const expectations = revision === '5.3' ? baseline : {...baseline, isolated: [1, 3]};
  assert.deepEqual(observed, {'0': expectations, '120': expectations, '960': expectations});
}

function sample(version: string, total: number, differences: number) {
  return z.object({[version]: z.object({n_total: z.literal(total), n_errors: z.literal(differences)})});
}

/** Example: verifyWidths('5.3', report) requires five measured narrow discrepancies. */
export function verifyWidths(revision: string, report: unknown) {
  z.object({
    width: z.literal(80),
    height: z.literal(24),
    error: z.nullish(z.literal(false)),
    ucs_detect_version: z.literal('2.3.13'),
    wcwidth_version: z.literal('0.9.6'),
    test_results: z.object({
      emoji_vs15_results: sample('9.0.0', 12, 12),
      emoji_vs16_results: sample('9.0.0', 24, 23),
      emoji_zwj_results: sample('18.0.0', 12, 10),
      narrow_results: sample('18.0.0', 12, revision === '5.3' ? 5 : 0),
      ri_results: sample('18.0.0', 12, 0),
      unicode_wide_results: sample('18.0.0', 12, 11)
    })
  }).parse(report);
}
