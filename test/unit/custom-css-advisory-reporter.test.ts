/** @file Verify notification text, source attribution and suppression across reloads. */
import {expect, test} from 'bun:test';
import {createCustomCssAdvisoryReporter} from '../../app/config/custom-css/advisory-reporter';
import {CUSTOM_CSS_GUIDE_URL, renderCustomCssAdvisory} from '../../app/config/custom-css-presentation';
import {RETIRED_STYLE_HOOKS} from '../../app/config/custom-css/retired-style-hooks';

const guide = `${CUSTOM_CSS_GUIDE_URL}.`;
test('combine findings from global and profile CSS without repeating on reload', () => {
  const reporter = createCustomCssAdvisoryReporter();
  const config = {css: '.tab_tab{}', termCSS: '/*old*/', profiles: [{config: {css: '.header_header{}'}}]};
  const expected = `Retired CSS selectors: .header_header, .tab_tab. termCSS has no effect. Move its rules to css. See ${guide}`;
  const advisory = reporter.reportConfig(config);
  expect(advisory).toEqual({kind: 'config', names: ['header_header', 'tab_tab'], inert: true});
  if (!advisory) throw new Error('Expected a custom CSS advisory');
  expect(renderCustomCssAdvisory(advisory)).toEqual({title: 'Configuration warning', body: expected});
  expect(reporter.reportConfig({...config, css: '.tab_tab {color:red}'})).toBeUndefined();
  expect(reporter.reportConfig({termCSS: '', css: '.tab_tabTab{}'})).toBeUndefined();
  expect(reporter.reportConfig(config)).toEqual(advisory);
});

test('cap the displayed selector list without hiding changed findings', () => {
  const reporter = createCustomCssAdvisoryReporter();
  const hooks = RETIRED_STYLE_HOOKS.map(({className}) => `.${className}`).toSorted();
  for (const end of [6, 7]) {
    const advisory = reporter.reportConfig({termCSS: '', css: `${hooks.slice(0, end).join(',')}{}`});
    if (!advisory) throw new Error('Expected a custom CSS advisory');
    expect(renderCustomCssAdvisory(advisory).body).toBe(
      `Retired CSS selectors: ${hooks.slice(0, 5).join(', ')} and ${end - 5} more. See ${guide}`
    );
  }
});

test('profile findings share one notification history per plug-in', () => {
  const {reportPluginHooks} = createCustomCssAdvisoryReporter();
  const expected = `Retired CSS selectors: .header_header, .tab_tab. See ${guide}`;
  const alpha = reportPluginHooks('alpha', ['tab_tab', 'header_header', 'tab_tab']);
  expect(alpha).toEqual({kind: 'plugin', name: 'alpha', names: ['header_header', 'tab_tab']});
  if (!alpha) throw new Error('Expected a plug-in CSS advisory');
  expect(renderCustomCssAdvisory(alpha)).toEqual({title: 'Plugin warning: alpha', body: expected});
  expect(reportPluginHooks('alpha', ['header_header', 'tab_tab'])).toBeUndefined();
  const beta = reportPluginHooks('beta', ['header_header', 'tab_tab']);
  if (!beta) throw new Error('Expected a plug-in CSS advisory');
  expect(renderCustomCssAdvisory(beta).body).toBe(expected);
  expect(reportPluginHooks('alpha', [])).toBeUndefined();
  const rearmed = reportPluginHooks('alpha', ['tab_tab']);
  if (!rearmed) throw new Error('Expected a rearmed plug-in CSS advisory');
  expect(renderCustomCssAdvisory(rearmed).body).toContain('.tab_tab');
});

test('the presentation adapter accepts a guide URL from its caller', () => {
  expect(
    renderCustomCssAdvisory({kind: 'config', names: ['tab_tab'], inert: false}, 'https://docs.example/custom-css')
  ).toEqual({
    title: 'Configuration warning',
    body: 'Retired CSS selectors: .tab_tab. See https://docs.example/custom-css.'
  });
});
