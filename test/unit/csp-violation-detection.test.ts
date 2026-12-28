/** @file Pin the Electron renderer marker emitted when a seeded inline script is blocked. */
import {expect, test} from 'bun:test';

import {detectCspViolations} from '../e2e/csp-violation-detection';

// Excerpt from Electron 45.2.1 with the build path removed.
const diagnostic =
  "[e2e][renderer-error] index.html:33 Executing inline script violates the following Content Security Policy directive 'script-src 'self''.";

test('matches only forwarded CSP violations before and after readiness', () => {
  const lines = [
    diagnostic,
    '[e2e] renderer-ready',
    '[e2e][renderer-error] unrelated failure',
    'Content Security Policy startup check',
    diagnostic
  ];
  expect(detectCspViolations(lines.join('\r\n'))).toEqual([diagnostic, diagnostic]);
});
