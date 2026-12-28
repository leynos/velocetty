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

const marker = '[e2e][renderer-error]';
const markerCut = fc.integer({min: 1, max: marker.length - 1});

test('interleaved pipe reads preserve both renderer errors including unterminated lines', () => {
  fc.assert(
    fc.property(markerCut, markerCut, suffix, fc.boolean(), (outCut, errCut, text, stderrFirst) => {
      const {stdout, stderr, tracker} = capture();
      const message = `Content Security Policy λ🚀 ${text}!`;
      const out = `${marker} app.js:42 ${message}`;
      const err = `${marker} other.js:5 separate failure`;
      const chunks = [
        {pipe: stdout, line: out, cut: outCut},
        {pipe: stderr, line: err, cut: errCut}
      ];
      const ordered = stderrFirst ? chunks.toReversed() : chunks;
      for (const {pipe, line, cut} of ordered) pipe.write(Buffer.from(line.slice(0, cut)));
      for (const {pipe, line, cut} of ordered) pipe.end(Buffer.from(line.slice(cut)));
      expect(tracker.extractCriticalRendererErrors()).toEqual([message, 'separate failure']);
      expect(tracker.getDiagnosticOutput()).toBe(`${out}\n${err}`);
    }),
    {numRuns: fastCheckRunCount()}
  );
});

test('readiness matches within a pipe even with a warning between marker fragments', async () => {
  const {stdout, stderr, tracker} = capture();
  const ready = /\[e2e\] renderer-ready/;
  const pending = tracker.waitForSpawnOutput(ready, 1000);
  stdout.write('[e2e] render');
  stderr.end('warning\n');
  stdout.end('er-ready');
  expect(tracker.getOutput()).toBe('[e2e] renderwarning\ner-ready');
  await pending;
  await tracker.waitForSpawnOutput(ready, 1000);
  expect(tracker.getDiagnosticOutput()).toBe('[e2e] renderer-ready\nwarning\n');
});

test('unrelated partial writes cannot manufacture readiness or a renderer error', async () => {
  const {stdout, stderr, tracker} = capture();
  stdout.end('[e2e] render');
  stderr.end('er-ready');
  await expect(tracker.waitForSpawnOutput(/renderer-ready/, 5)).rejects.toThrow('Timed out');
  const other = capture();
  other.stdout.end('[e2e][renderer-');
  other.stderr.end('error] Content Security Policy');
  expect(other.tracker.extractCriticalRendererErrors()).toEqual([]);
  expect(other.tracker.getDiagnosticOutput()).not.toContain(marker);
});
