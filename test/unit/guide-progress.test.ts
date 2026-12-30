/** @file Keep the guide's progress and clear commands in sync with the packaged scenario. */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {guideProgressReports} from '../testUtils/guide-progress';

test('the guide reports 35 percent and then clears the indicator', () => {
  expect(guideProgressReports()).toEqual(['1;35', '0']);
});

// Mutate a canonical copy before exercising both checkout formats. A literal
// LF in a replacement pattern otherwise silently misses a CRLF boundary.
const guide = readFileSync('docs/users-guide.md', 'utf8').replaceAll('\r\n', '\n');
const marker = '<!-- tested-example: terminal-progress -->';
const invalidExamples = {
  missing: guide.replace(marker, ''),
  duplicate: guide + marker,
  unterminated: guide.replace("\\007'\n```", String.raw`\007'`),
  unexpected: guide.replace('sleep 2\nprintf', 'sleep 3\nprintf')
};

for (const [format, newline] of Object.entries({LF: '\n', CRLF: '\r\n'})) {
  test(`accepts the published progress example with ${format}`, () => {
    expect(guideProgressReports(guide.replaceAll('\n', newline))).toEqual(['1;35', '0']);
  });

  for (const [name, text] of Object.entries(invalidExamples)) {
    test(`rejects the ${name} progress example with ${format}`, () => {
      expect(text).not.toBe(guide);
      expect(() => guideProgressReports(text.replaceAll('\n', newline))).toThrow();
    });
  }
}
