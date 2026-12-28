/**
 * @file Filter forwarded [e2e][renderer-error] markers for Chromium CSP failures.
 * renderer-csp.e2e.test.ts and test/unit/csp-violation-detection.test.ts use
 * detectCspViolations to distinguish policy violations from other messages.
 */

/** Example: a CSP error returns its full diagnostic line while an unrelated warning returns an empty list. */
export const detectCspViolations = (output: string): string[] =>
  output
    .split(/\r?\n/)
    .filter((line) => line.includes('[e2e][renderer-error]') && /content security policy/i.test(line));

/** Example: a console warning on stderr cannot interrupt a stdout CSP marker. */
export const detectSpawnCspViolations = (tracker: {getDiagnosticOutput(): string}) =>
  detectCspViolations(tracker.getDiagnosticOutput());
