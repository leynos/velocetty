/** @file Verify notification text, source attribution and suppression across reloads. */
import {expect, test} from 'bun:test';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {RETIRED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';

const guide = 'https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.';
test('combine findings from global and profile CSS without repeating on reload', () => {
  const reporter = createCustomCssAdvisoryReporter();
  const config = {css: '.tab_tab{}', termCSS: '/*old*/', profiles: [{config: {css: '.header_header{}'}}]};
  const expected =
    'Retired CSS selectors: .header_header, .tab_tab. termCSS has no effect. Move its rules to css. See ' + guide;
  expect(reporter.reportConfig(config).warning).toBe(expected);
  expect(reporter.reportConfig({...config, css: '.tab_tab {color:red}'}).warning).toBeUndefined();
  expect(reporter.reportConfig({termCSS: '', css: '.tab_tabTab{}'}).warning).toBeUndefined();
  expect(reporter.reportConfig(config).warning).toBe(expected);
});

test('cap the displayed selector list without hiding changed findings', () => {
  const reporter = createCustomCssAdvisoryReporter();
  const hooks = RETIRED_STYLE_HOOKS.map(({className}) => '.' + className).toSorted();
  for (const end of [6, 7]) {
    const {warning} = reporter.reportConfig({termCSS: '', css: hooks.slice(0, end).join(',') + '{}'});
    expect(warning).toBe(`Retired CSS selectors: ${hooks.slice(0, 5).join(', ')} and ${end - 5} more. See ${guide}`);
  }
});

test('profile findings share one notification history per plug-in', () => {
  const {reportPluginHooks} = createCustomCssAdvisoryReporter();
  const expected = 'Retired CSS selectors: .header_header, .tab_tab. See ' + guide;
  expect(reportPluginHooks('alpha', ['tab_tab', 'header_header', 'tab_tab'])).toBe(expected);
  expect(reportPluginHooks('alpha', ['header_header', 'tab_tab'])).toBeUndefined();
  expect(reportPluginHooks('beta', ['header_header', 'tab_tab'])).toBe(expected);
  expect(reportPluginHooks('alpha', [])).toBeUndefined();
  expect(reportPluginHooks('alpha', ['tab_tab'])).toContain('.tab_tab');
});
