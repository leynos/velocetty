/** @file Verify window navigation turns only file and web URLs into session drops. */
import {fileURLToPath} from 'node:url';

import {expect, test} from 'bun:test';

import {terminalDrop} from '../../app/utils/terminal-drop';

test('accepted file and web URLs prevent navigation and reach the session port', () => {
  const drops: unknown[] = [];
  const handler = terminalDrop((data) => drops.push(data));
  let prevented = 0;
  const event = {preventDefault: () => prevented++};
  const file = 'file:///C:/example%20file.txt';
  const web = 'https://example.org/path';

  handler.navigate(event, file);
  handler.navigate(event, web);

  expect(prevented).toBe(2);
  expect(drops).toEqual([
    {uid: null, data: fileURLToPath(file), escaped: true},
    {uid: null, data: web}
  ]);
});

test('unsupported schemes keep their normal window navigation', () => {
  const drops: unknown[] = [];
  const handler = terminalDrop((data) => drops.push(data));
  let prevented = false;

  handler.navigate(
    {
      preventDefault: () => {
        prevented = true;
      }
    },
    'about:blank'
  );

  expect(prevented).toBe(false);
  expect(drops).toEqual([]);
});
