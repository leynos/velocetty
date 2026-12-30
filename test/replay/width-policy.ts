/**
 * @file Compare Unicode 11 cursor and width measurements for each xterm generation.
 * capability-session.ts checks cursor.py reports, the ucs-detect summary and the
 * individual advances collected by width-samples.py against the pinned JSON fixtures.
 */
import samples from './width-samples.json';
import {z} from 'zod';
import assert from 'node:assert/strict';
import widths from './widths-5.3.json';
import baseline from './cursor-5.3.json';

/** Example: 5.5 and 6.0 count U+0600 as a column across a colour boundary. */
export function verifyCursor(revision: string, observed: unknown) {
  if (!['5.3', '5.5', '6.0'].includes(revision)) throw new Error('Unclassified revision');
  const expectations = revision === '5.3' ? baseline : {...baseline, isolated: [1, 3]};
  assert.deepEqual(observed, {'0': expectations, '120': expectations, '960': expectations});
}

export const generation = z.enum(['5.3', '5.5', '6.0']);

const reportSchema = z.object({
  width: z.literal(80),
  height: z.literal(24),
  error: z.nullish(z.literal(false)),
  ucs_detect_version: z.literal('2.3.13'),
  wcwidth_version: z.literal('0.9.6'),
  test_results: z.record(z.string(), z.unknown())
});

/** Example: a different five narrow discrepancies fail even if the total is unchanged. */
export function verifyWidths(revision: string, report: unknown) {
  const runtime = generation.parse(revision);
  const observed = reportSchema.parse(report).test_results;
  const narrow = {'18.0.0': {failed_codepoints: [], n_errors: 0, n_total: 12, pct_success: 100}};
  const expected = runtime === '5.3' ? widths : {...widths, narrow_results: narrow};
  for (const [category, measurements] of Object.entries(expected)) {
    assert.deepEqual(observed[category], measurements, `Unexpected width measurements in ${category}`);
  }
}

/** Example: changing a successful flag to another two-cell flag fails this comparison. */
export function verifySamples(revision: string, observed: unknown) {
  const runtime = generation.parse(revision);
  const expected = samples.map(([category, input, width, original, scoped]) => [
    category,
    input,
    width,
    runtime === '5.3' ? original : scoped,
    0
  ]);
  assert.deepEqual(observed, expected, 'Unexpected width sample, cursor advance or row change');
}
