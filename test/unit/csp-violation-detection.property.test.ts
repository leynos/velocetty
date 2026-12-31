/**
 * @file Exercise the CSP startup check where the spawn tracker meets the line filter.
 * Vary decoded chunk boundaries independently of line endings and message order.
 * These tests import the same helpers as renderer-csp.e2e.test.ts without launching Electron.
 */
import {expect, test} from 'bun:test';
import fc from 'fast-check';

import {detectCspViolations} from '../e2e/csp-violation-detection';
import {createSpawnOutputTracker} from '../e2e/spawn-output';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

const marker = '[e2e][renderer-error]';
const policy = 'Content Security Policy';
const sentinel = 'Executing inline script violates the Content Security Policy';
const separator = fc.constantFrom('\n', '\r\n');
const fragment = fc.string({unit: 'grapheme', maxLength: 40}).map((text) => text.replaceAll(/[\r\n]/g, ' '));
const body = fc.oneof(
  fragment,
  fc.constantFrom('[e2e] renderer-ready', marker, `${marker} DevTools failed to load source map`),
  fc.mixedCase(fc.constant(policy)),
  fc.mixedCase(fc.constant(policy)).map((message) => `${marker} index.html:34 ${message}`)
);
const line = fc.tuple(fragment, body, fragment).map((pieces) => pieces.join(''));
const stream = fc.array(fc.record({line, separator}), {maxLength: 24});

const chunkPositions = fc.array(fc.nat(), {maxLength: 64});

function joinLines(records: readonly {line: string; separator: string}[]): string {
  return records.map(({line, separator}) => line + separator).join('');
}

test('CSP filtering preserves the exact subsequence of forwarded policy diagnostics', () => {
  fc.assert(
    fc.property(stream, line, (records, tail) => {
      const lines = [...records.map((record) => record.line), tail];
      const expected = lines.filter(
        (value) => value.includes(marker) && value.toLowerCase().includes(policy.toLowerCase())
      );
      const output = joinLines(records) + tail;
      expect(detectCspViolations(output)).toEqual(expected);
      expect(detectCspViolations(output.replaceAll('[', ''))).toEqual([]);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('arbitrary chunk boundaries preserve the spawn buffer, critical errors and CSP diagnostics', () => {
  fc.assert(
    fc.property(stream, separator, chunkPositions, (records, ending, positions) => {
      const prefix = joinLines(records);
      const diagnostic = `${marker} index.html:34 ${sentinel}`;
      const output = `${prefix + diagnostic + ending + marker} app.js:7 other failure`;
      const whole = createSpawnOutputTracker();
      whole.appendOutputChunk(output);
      const split = createSpawnOutputTracker();
      // Always cut inside a real marker, even when the generated positions shrink to nothing.
      const cuts = positions.map((offset) => offset % (output.length + 1));
      cuts.push(prefix.length + 3, output.length);
      let start = 0;
      for (const end of cuts.toSorted((a, b) => a - b)) {
        split.appendOutputChunk(output.slice(start, end));
        start = end;
      }
      const captured = split.getOutput();
      const critical = split.extractCriticalRendererErrors();
      const violations = detectCspViolations(captured);
      expect(captured).toBe(output);
      expect(captured).toBe(whole.getOutput());
      expect(critical).toEqual(whole.extractCriticalRendererErrors());
      expect(critical).toContain(sentinel);
      expect(violations).toEqual(detectCspViolations(whole.getOutput()));
      expect(violations).toContain(diagnostic);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
