/** @file Check progress labels remain readable without colour or graphics. */
import {afterAll, beforeAll, expect, test} from 'bun:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ProgressBadge} from '../../lib/progress/progress-badge';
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
  expect(markup).toContain('35%</output>');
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
    expect(markup).toContain('aria-label=');
  }
});
