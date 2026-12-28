/** @file Detect Chromium CSP errors among the main process's forwarded renderer markers. */

/** Example: a CSP error returns its full diagnostic line while an unrelated warning returns an empty list. */
export const detectCspViolations = (output: string): string[] =>
  output
    .split(/\r?\n/)
    .filter((line) => line.includes('[e2e][renderer-error]') && /content security policy/i.test(line));
