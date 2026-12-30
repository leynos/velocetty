/** @file Check progress labels remain readable without colour or graphics. */
import {afterAll, beforeAll, expect, test} from 'bun:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ProgressBadge, SingleTabProgress} from '../../lib/progress/progress-badge';
import Tab from '../../lib/components/tab';
import type {ProgressReport} from '../../shared/src/types/progress';

const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
beforeAll(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {languages: ['en'], language: 'en'}
  });
});
afterAll(() => {
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
});

test('shows a percentage and multi-pane summary in accessible text', () => {
  const markup = renderToStaticMarkup(
    createElement(ProgressBadge, {
      progress: {kind: 'normal', value: 35, paneCount: 3, reportedCount: 2},
      placement: 'tab'
    })
  );
  expect(markup).toContain('<output');
  expect(markup).toContain('35% (2/3)</output>');
  expect(markup).toContain('aria-label="Progress: 35%; 2 of 3 panes reporting"');
});

test('distinguishes paused, error and unknown progress without colour', () => {
  const cases: readonly (readonly [ProgressReport, string])[] = [
    [{kind: 'error'}, 'Error'],
    [{kind: 'paused'}, 'Paused'],
    [{kind: 'indeterminate'}, 'Busy']
  ];
  for (const [progress, label] of cases) {
    const markup = renderToStaticMarkup(createElement(ProgressBadge, {progress, placement: 'pane'}));
    expect(markup).toContain(`>${label}</output>`);
    const status = {
      normal: '',
      error: 'Progress error',
      paused: 'Progress paused',
      indeterminate: 'Working, progress unknown'
    }[progress.kind];
    expect(markup).toContain(`aria-label="${status}"`);
  }
});

test('the tab passes the split-pane summary into its accessible output', () => {
  const markup = renderToStaticMarkup(
    createElement(Tab, {
      borderColor: '#000',
      hasActivity: false,
      isActive: true,
      isFirst: true,
      isLast: true,
      onClose: () => {},
      onSelect: () => {},
      text: 'Shell',
      progress: {kind: 'normal', value: 35, paneCount: 2, reportedCount: 1}
    })
  );
  expect(markup).toContain('35% (1/2)</output>');
  expect(markup).toContain('aria-label="Progress: 35%; 1 of 2 panes reporting"');
});

test('moving a split summary into the tab strip unmounts the title live region', () => {
  const tab = {progress: {kind: 'normal', value: 20, paneCount: 2, reportedCount: 2}} as const;
  const title = (multiple: boolean) =>
    renderToStaticMarkup(createElement(SingleTabProgress, {tabs: multiple ? [tab, tab] : [tab]}));
  expect(title(false)).toContain('20% (2/2)');
  expect(title(true)).toBe('');
});
