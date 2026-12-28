/**
 * @file Exercise the shared spawn tracker with raw bytes from both child pipes.
 * Vary read boundaries independently of UTF-8 character and renderer marker boundaries.
 */
import {expect, test} from 'bun:test';
import {PassThrough} from 'node:stream';
import fc from 'fast-check';

import {createSpawnOutputTracker, setupSpawnOutputHandlers} from '../e2e/spawn-output';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';

function capture() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const tracker = createSpawnOutputTracker();
  setupSpawnOutputHandlers({stdout, stderr}, tracker);
  return {stdout, stderr, tracker};
}

test('stdout and stderr keep independent partial UTF-8 characters', () => {
  const {stdout, stderr, tracker} = capture();
  const rocket = Buffer.from('🚀');
  const euro = Buffer.from('€');
  stdout.write(rocket.subarray(0, 2));
  stderr.write(euro.subarray(0, 1));
  expect(tracker.getOutput()).toBe('');
  stderr.end(euro.subarray(1));
  stdout.end(rocket.subarray(2));
  expect(tracker.getOutput()).toBe('€🚀');
});

const boundaries = fc.array(fc.nat(), {maxLength: 32});
const suffix = fc.string({unit: fc.constantFrom('a', ' ', 'λ', '€', '🚀', '見', 'é'), maxLength: 16});

test('splitting a UTF-8 diagnostic at arbitrary byte offsets preserves the message and complete output', () => {
  fc.assert(
    fc.property(fc.boolean(), boundaries, suffix, (useStdout, offsets, text) => {
      const {stdout, stderr, tracker} = capture();
      const pipe = useStdout ? stdout : stderr;
      const message = `failed λ€🚀 ${text}!`;
      const line = `[e2e][renderer-error] app.js:42 ${message}\r\n`;
      const bytes = Buffer.from(line);
      const cuts = offsets.map((offset) => offset % (bytes.length + 1));
      let start = 0;
      for (const end of cuts.toSorted((a, b) => a - b)) {
        pipe.write(bytes.subarray(start, end));
        start = end;
      }
      pipe.write(bytes.subarray(start));
      stdout.end();
      stderr.end();
      expect(tracker.getOutput()).toBe(line);
      expect(tracker.extractCriticalRendererErrors()).toEqual([message]);
    }),
    {numRuns: fastCheckRunCount()}
  );
});
