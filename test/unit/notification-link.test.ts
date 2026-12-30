/** @file Click the notification link through React without starting an external application.
 * The suite exercises notification-link.
 */
import {expect, spyOn, test} from 'bun:test';
import {act, createElement} from 'react';

import {createRoot} from 'react-dom/client';
import {NotificationLink} from '../../lib/components/notification-link';
import {setupHappyDom} from '../testUtils/happy-dom';

test('clicking more checks the current destination and reports only a fixed refusal category', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const root = createRoot(container);
  const opened: string[] = [];
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const open = (href: string) => opened.push(href);
    const href = 'https://example.org/';
    await act(async () => {
      root.render(createElement(NotificationLink, {href, open}));
    });
    const link = container.querySelector('a');
    if (!link) throw new Error('Missing notification link');
    expect(link.textContent).toBe('more');
    for (const destination of [href, 'http://example.org/', 'ssh://example.org', 'file:///example']) {
      link.href = destination;
      const click = new globalThis.window.MouseEvent('click', {bubbles: true, cancelable: true});
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
    }
    expect(opened).toEqual([href, 'http://example.org/']);
    expect(warn.mock.calls).toEqual([
      ['[notification]', {category: 'invalid-web-link'}],
      ['[notification]', {category: 'invalid-web-link'}]
    ]);
  } finally {
    warn.mockRestore();
    await act(async () => {
      root.unmount();
    });
    cleanup();
  }
});
