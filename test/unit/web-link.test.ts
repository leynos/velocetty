/** @file Plain and labelled terminal links share the same activation policy. */
import {expect, test} from 'bun:test';
import {webUrl} from '../../app/utils/web-url';
import {createWebLinkHandler} from '../../lib/utils/web-link';

test('only activated HTTP(S) destinations reach the browser once', () => {
  const opened: string[] = [];
  let modifier: 'ctrl' | 'alt' = 'ctrl';
  const activate = createWebLinkHandler(
    () => modifier,
    (url) => {
      const destination = webUrl(url);
      if (destination) opened.push(destination);
    }
  );
  const plain = {ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
  activate(plain, 'https://example.org/');
  const click = {...plain, ctrlKey: true};
  for (const value of ['', 'invalid', 'about:blank', 'file:///tmp', 'https://example.org/', 'http://example.org/']) {
    activate(click, value);
  }
  modifier = 'alt';
  activate(click, 'https://example.org/old');
  activate({...plain, altKey: true}, 'https://example.org/new');
  expect(opened).toEqual(['https://example.org/', 'http://example.org/', 'https://example.org/new']);
});

test('the main process rejects non-web destinations and malformed input', () => {
  for (const value of [null, 42, {}, 'http://', 'file:///tmp', 'about:blank', 'https://example.org/\n']) {
    expect(webUrl(value)).toBeUndefined();
  }
  expect(webUrl('HTTPS://EXAMPLE.ORG')).toBe('https://example.org/');
});

test('the default accepts one ordinary click per plain or labelled destination', () => {
  const opened: string[] = [];
  const activate = createWebLinkHandler(
    () => '',
    (url) => opened.push(url)
  );
  const click = {ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
  activate(click, 'http://example.org/plain');
  activate(click, 'https://example.org/labelled');
  expect(opened).toEqual(['http://example.org/plain', 'https://example.org/labelled']);
});
