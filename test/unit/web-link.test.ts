/** @file Plain and labelled terminal links share the same activation policy. */
import {expect, test} from 'bun:test';
import {webUrl} from '../../app/utils/web-url';
import {
  createLinkGestureState,
  createWebLinkHandler,
  isMacControlClick,
  isPrimaryLinkActivation
} from '../../lib/utils/web-link';
import {macControlClick} from '../testUtils/link-activation-events';

test('only activated HTTP(S) destinations reach the browser once', () => {
  const opened: string[] = [];
  let modifier: 'ctrl' | 'alt' = 'ctrl';
  const activate = createWebLinkHandler(
    () => modifier,
    async (url) => {
      opened.push(url);
    },
    false
  );
  const plain = {button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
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
  expect(webUrl('HTTPS://EXAMPLE.ORG')).toBe('HTTPS://EXAMPLE.ORG');
  expect(webUrl('https://example.org/a/../b%2Fc?q=One#L42')).toBe('https://example.org/a/../b%2Fc?q=One#L42');
});

test('the default accepts one ordinary click per plain or labelled destination', () => {
  const opened: string[] = [];
  const activate = createWebLinkHandler(
    () => '',
    async (url) => {
      opened.push(url);
    },
    false
  );
  const click = {button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false};
  activate(click, 'http://example.org/plain');
  activate(click, 'https://example.org/labelled');
  expect(opened).toEqual(['http://example.org/plain', 'https://example.org/labelled']);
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
  activate({...macControlClick, button: 2}, 'https://example.org/');
  activate(macControlClick, 'https://example.org/');
  expect(opened).toEqual([]);
});

test('renderer anchors share the macOS context-menu activation guard', () => {
  expect(isPrimaryLinkActivation(macControlClick, true)).toBe(false);
  expect(isMacControlClick(macControlClick, true)).toBe(true);
  expect(isMacControlClick(macControlClick, false)).toBe(false);
  expect(isPrimaryLinkActivation({button: 2, ctrlKey: false}, false)).toBe(false);
  expect(isPrimaryLinkActivation({button: 0, ctrlKey: false}, true)).toBe(true);
  expect(isPrimaryLinkActivation({button: 0, ctrlKey: true}, false)).toBe(true);
});

test('only a stationary configured Shift-click can override incremental selection', () => {
  const opened: string[] = [];
  let reporting = false;
  let selected = true;
  const gesture = createLinkGestureState();
  const activate = createWebLinkHandler(
    'shift',
    async (url) => {
      opened.push(url);
    },
    false,
    {
      terminal: {
        get modes() {
          return {mouseTrackingMode: reporting ? 'vt200' : 'none'} as const;
        },
        hasSelection: () => selected
      },
      gesture
    }
  );
  const click = {button: 0, ctrlKey: false, metaKey: false, shiftKey: true, altKey: false};
  gesture.onPointerDown(click);
  activate(click, 'https://example.org/drag');
  gesture.onPointerMove();
  selected = false;
  activate(click, 'https://example.org/unanchored');
  selected = true;
  activate(click, 'https://example.org/moved');
  expect(opened).toEqual(['https://example.org/drag']);

  gesture.onPointerDown(click);
  reporting = true;
  activate(click, 'https://example.org/application');
  reporting = false;
  expect(opened).toEqual(['https://example.org/drag']);
});
