/** @file Pin the Electron renderer marker emitted when a seeded inline script is blocked. */
import {PassThrough} from 'node:stream';
import {expect, test} from 'bun:test';

import {createSpawnOutputTracker, setupSpawnOutputHandlers} from '../e2e/spawn-output';
import {detectCspViolations, detectSpawnCspViolations} from '../e2e/csp-violation-detection';

// EP-M0 capture: https://github.com/leynos/velocetty/pull/378#issuecomment-8135440259
// Retain line 34 through its first sentence. Strip only the file:///<worktree>/dist/app/
// prefix and omit Chromium's subsequent remediation and blocking text.
const diagnostic =
  "[e2e][renderer-error] index.html:34 Executing inline script violates the following Content Security Policy directive 'script-src 'self''.";

test('filters unrelated messages and preserves repeated forwarded CSP violations', () => {
  const lines = [
    diagnostic,
    '[e2e] renderer-ready',
    '[e2e][renderer-error] unrelated failure',
    'Content Security Policy startup check',
    diagnostic
  ];
  expect(detectCspViolations(lines.join('\r\n'))).toEqual([diagnostic, diagnostic]);
});

test('discarding the renderer marker prevents a raw Chromium diagnostic from passing the control', () => {
  expect(detectCspViolations(diagnostic.replace('[e2e][renderer-error] ', ''))).toEqual([]);
});

test('a stderr warning cannot interrupt a stdout policy violation', () => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const tracker = createSpawnOutputTracker();
  setupSpawnOutputHandlers({stdout, stderr}, tracker);
  stdout.write(diagnostic.slice(0, 9));
  stderr.write('unrelated browser warning\n');
  stdout.write(diagnostic.slice(9));
  stdout.end();
  stderr.end();
  expect(detectSpawnCspViolations(tracker)).toEqual([diagnostic]);
});
