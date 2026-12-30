/** @file Keep the guide's progress and clear commands in sync with the packaged scenario. */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {guideProgressReports} from '../testUtils/guide-progress';

test('the guide reports 35 percent and then clears the indicator', () => {
  expect(guideProgressReports()).toEqual(['1;35', '0']);
});

const guide = readFileSync('docs/users-guide.md', 'utf8');
const marker = '<!-- tested-example: terminal-progress -->';
for (const [name, text] of Object.entries({
  missing: guide.replace(marker, ''),
  duplicate: guide + marker,
  unterminated: guide.replace("\\007'\n```", String.raw`\007'`),
  unexpected: guide.replace('sleep 2\nprintf', 'sleep 3\nprintf')
})) {
  test(`rejects the ${name} progress example`, () => {
    expect(() => guideProgressReports(text)).toThrow();
  });
}
