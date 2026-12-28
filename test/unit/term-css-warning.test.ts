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

test('reports the inert key once until the finding clears', () => {
  const notifications: Array<{title: string; body: string}> = [];
  const notify = (title: string, body: string) => notifications.push({title, body});
  const reporter = createCustomCssAdvisoryReporter({notify});

  reporter.reportConfig({termCSS: ' '});
  expect(notifications).toEqual([]);

  reporter.reportConfig({termCSS: '.term_term {}'});
  expect(notifications).toEqual([
    {
      title: 'Configuration warning',
      body: 'termCSS has no effect. Move its rules to css. See https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.'
    }
  ]);

  reporter.reportConfig({termCSS: '.term_term {}'});
  reporter.reportConfig({termCSS: '.term_active {}'});
  expect(notifications).toHaveLength(1);

  reporter.reportConfig({termCSS: ''});
  reporter.reportConfig({termCSS: '/* comment */'});
  expect(notifications).toHaveLength(2);
});

test('separate configuration roots keep independent warning state even with one notifier', () => {
  const warnings: string[] = [];
  const notify = (_title: string, body: string) => warnings.push(body);
  const first = createCustomCssAdvisoryReporter({notify});
  const second = createCustomCssAdvisoryReporter({notify});
  expect(first.reportConfig({termCSS: '.term_term {}'})).toEqual({finding: 'inert-term-css', transition: 'warn'});
  expect(first.reportConfig({termCSS: '.term_active {}'}).transition).toBe('unchanged');
  expect(second.reportConfig({termCSS: '.term_term {}'}).transition).toBe('warn');
  expect(first.reportConfig({termCSS: ''})).toEqual({finding: 'clear', transition: 'rearm'});
  expect(second.reportConfig({termCSS: '.term_term {}'}).transition).toBe('unchanged');
  expect(warnings).toHaveLength(2);
});

test('profile-only values warn once and clearing all profiles rearms the warning', () => {
  const warnings: string[] = [];
  const reporter = createCustomCssAdvisoryReporter({notify: (_title, body) => warnings.push(body)});
  const check = (termCSS: string) =>
    reporter.reportConfig({termCSS: '', profiles: [{config: {}}, {config: {termCSS}}]});
  check('  ');
  expect(warnings).toHaveLength(0);
  check('.term {}');
  check('/* another profile rule */');
  expect(warnings).toHaveLength(1);
  check('');
  check('.term {}');
  expect(warnings).toHaveLength(2);
});
