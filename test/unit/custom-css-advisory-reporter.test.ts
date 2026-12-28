/** @file Verify notification text, source attribution and suppression across reloads. */
import {expect, test} from 'bun:test';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {RETIRED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';

const guide = 'https://github.com/leynos/velocetty/blob/main/docs/users-guide.md#custom-css.';
function setup() {
  const calls: string[][] = [];
  const reporter = createCustomCssAdvisoryReporter({notify: (title, body) => calls.push([title, body])});
  return {calls, reporter};
}
test('combine findings from global and profile CSS without repeating on reload', () => {
  const {calls, reporter} = setup();
  const config = {css: '.tab_tab{}', termCSS: '/*old*/', profiles: [{config: {css: '.header_header{}'}}]};
  reporter.reportConfig(config);
  reporter.reportConfig({...config, css: '.tab_tab {color:red}'});
  expect(calls).toEqual([
    [
      'Configuration warning',
      'Retired CSS selectors: .header_header, .tab_tab. termCSS has no effect. Move its rules to css. See ' + guide
    ]
  ]);
  reporter.reportConfig({termCSS: '', css: '.tab_tabTab{}'});
  expect(calls).toHaveLength(1);
  reporter.reportConfig(config);
  expect(calls).toHaveLength(2);
});
test('report only selectors added by a named plugin', () => {
  const {calls, reporter} = setup();
  for (const name of ['alpha', 'alpha', 'beta']) {
    expect(reporter.reportPlugin(name, '.tab_tab{}', '.tab_tab{} .header_header{}')).toEqual(['header_header']);
  }
  expect(calls.map(([title]) => title)).toEqual(['Plugin warning: alpha', 'Plugin warning: beta']);
});
test('cap the displayed selector list without hiding changed findings', () => {
  const {calls, reporter} = setup();
  const hooks = RETIRED_STYLE_HOOKS.map(({className}) => '.' + className).toSorted();
  for (const end of [6, 7]) reporter.reportConfig({termCSS: '', css: hooks.slice(0, end).join(',') + '{}'});
  expect(calls[0][1]).toBe('Retired CSS selectors: ' + hooks.slice(0, 5).join(', ') + ' and 1 more. See ' + guide);
  expect(calls).toHaveLength(2);
});

test('profile findings share one notification history per plug-in', () => {
  const {calls, reporter} = setup();
  reporter.reportPluginHooks('alpha', ['tab_tab', 'header_header', 'tab_tab']);
  reporter.reportPluginHooks('alpha', ['header_header', 'tab_tab']);
  reporter.reportPluginHooks('alpha', []);
  reporter.reportPluginHooks('alpha', ['tab_tab']);
  expect(calls).toHaveLength(2);
  expect(calls[0][1]).toBe('Retired CSS selectors: .header_header, .tab_tab. See ' + guide);
});
