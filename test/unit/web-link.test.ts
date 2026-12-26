/** @file Plain and labelled terminal links share the same activation policy. */
import {expect, test} from 'bun:test';
import {createWebLinkHandler} from '../../lib/utils/web-link';

test('only activated HTTP(S) destinations reach the browser once', () => {
  const opened: string[] = [];
  const activate = createWebLinkHandler('ctrl', async (url) => {
    opened.push(url);
  });
  const plain = {ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
  activate(plain, 'https://example.org/');
  const click = {...plain, ctrlKey: true};
  for (const value of ['', 'invalid', 'about:blank', 'file:///tmp', 'https://example.org/', 'http://example.org/']) {
    activate(click, value);
  }
  expect(opened).toEqual(['https://example.org/', 'http://example.org/']);
});
