/** @file Verifies independent log windows including suppression at interval boundaries. */
import {expect, test} from 'bun:test';
import {OutputLogWindow} from '../../lib/utils/output-log-window';

test('a suppressed event does not extend the interval or consume another category', () => {
  const warnings = new OutputLogWindow();
  const summaries = new OutputLogWindow(20);
  expect(warnings.admit(1)).toBe(true);
  expect(warnings.admit(1000)).toBe(false);
  expect(summaries.admit(1000)).toBe(true);
  expect(warnings.admit(1001)).toBe(true);
  expect(summaries.admit(1019)).toBe(false);
  expect(summaries.admit(1020)).toBe(true);
});
