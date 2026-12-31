/** @file Checks the warning for the inert termCSS configuration key. */
import {expect, test} from 'bun:test';

import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {hasInertTermCss} from '../../app/config/custom-css/advisory-policy';

test('only non-empty termCSS has no effect', () => {
  expect(hasInertTermCss({termCSS: ''})).toBe(false);
  expect(hasInertTermCss({termCSS: ' \t\n '})).toBe(false);
  expect(hasInertTermCss({termCSS: '/* comment */'})).toBe(true);
  expect(hasInertTermCss({termCSS: '.term_term { color: red }'})).toBe(true);
});

test('separate configuration roots keep independent warning state', () => {
  const first = createCustomCssAdvisoryReporter();
  const second = createCustomCssAdvisoryReporter();
  expect(first.reportConfig({termCSS: '.term_term {}'})).toEqual({kind: 'config', names: [], inert: true});
  expect(first.reportConfig({termCSS: '.term_active {}'})).toBeUndefined();
  expect(second.reportConfig({termCSS: '.term_term {}'})).toEqual({kind: 'config', names: [], inert: true});
  expect(first.reportConfig({termCSS: ''})).toBeUndefined();
  expect(second.reportConfig({termCSS: '.term_term {}'})).toBeUndefined();
  expect(first.reportConfig({termCSS: '.term_term {}'})).toEqual({kind: 'config', names: [], inert: true});
});

test('profile-only values warn once and clearing all profiles rearms the warning', () => {
  const reporter = createCustomCssAdvisoryReporter();
  const check = (termCSS: string) =>
    reporter.reportConfig({termCSS: '', profiles: [{config: {}}, {config: {termCSS}}]});
  expect(check('  ')).toBeUndefined();
  expect(check('.term {}')).toEqual({kind: 'config', names: [], inert: true});
  expect(check('/* another profile rule */')).toBeUndefined();
  expect(check('')).toBeUndefined();
  expect(check('.term {}')).toEqual({kind: 'config', names: [], inert: true});
});
