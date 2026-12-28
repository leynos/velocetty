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
  expect(first.reportConfig({termCSS: '.term_term {}'})).toMatchObject({finding: 'inert-term-css', transition: 'warn'});
  expect(first.reportConfig({termCSS: '.term_active {}'}).transition).toBe('unchanged');
  expect(second.reportConfig({termCSS: '.term_term {}'}).transition).toBe('warn');
  expect(first.reportConfig({termCSS: ''})).toEqual({finding: 'clear', transition: 'rearm'});
  expect(second.reportConfig({termCSS: '.term_term {}'}).transition).toBe('unchanged');
});

test('profile-only values warn once and clearing all profiles rearms the warning', () => {
  const reporter = createCustomCssAdvisoryReporter();
  const check = (termCSS: string) =>
    reporter.reportConfig({termCSS: '', profiles: [{config: {}}, {config: {termCSS}}]}).transition;
  expect(check('  ')).toBe('unchanged');
  expect(check('.term {}')).toBe('warn');
  expect(check('/* another profile rule */')).toBe('unchanged');
  expect(check('')).toBe('rearm');
  expect(check('.term {}')).toBe('warn');
});
