/** @file Plain and labelled terminal links share the same activation policy. */
import {expect, test} from 'bun:test';
import {createWebLinkHandler, isPrimaryLinkActivation} from '../../lib/utils/web-link';

test('only activated HTTP(S) destinations reach the browser once', () => {
  const opened: string[] = [];
  const activate = createWebLinkHandler('ctrl', async (url) => {
    opened.push(url);
  });
  const plain = {button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
  activate(plain, 'https://example.org/');
  const click = {...plain, ctrlKey: true};
  for (const value of ['', 'invalid', 'about:blank', 'file:///tmp', 'https://example.org/', 'http://example.org/']) {
    activate(click, value);
  }
  expect(opened).toEqual(['https://example.org/', 'http://example.org/']);
});

test('secondary and macOS control clicks never activate a link', () => {
  const opened: string[] = [];
  const activate = createWebLinkHandler(
    '',
    async (url) => {
      opened.push(url);
    },
    true
  );
  const event = {button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
  activate({...event, button: 2}, 'https://example.org/');
  activate({...event, ctrlKey: true}, 'https://example.org/');
  expect(opened).toEqual([]);
});

test('renderer anchors share the macOS context-menu activation guard', () => {
  expect(isPrimaryLinkActivation({button: 0, ctrlKey: true}, true)).toBe(false);
  expect(isPrimaryLinkActivation({button: 2, ctrlKey: false}, false)).toBe(false);
  expect(isPrimaryLinkActivation({button: 0, ctrlKey: false}, true)).toBe(true);
  expect(isPrimaryLinkActivation({button: 0, ctrlKey: true}, false)).toBe(true);
});
