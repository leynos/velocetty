/** @file Verify update and download notification links at click time.
 * The suite exercises notifications.
 */
import {expect, spyOn, test} from 'bun:test';
import {act, createElement} from 'react';
import {createRoot} from 'react-dom/client';

import Notifications from '../../lib/components/notifications';
import type {NotificationsProps} from '../../typings/hyper';
import {setupHappyDom} from '../testUtils/happy-dom';

test('update and download links validate their current destination when clicked', async () => {
  const cleanup = await setupHappyDom();
  const container = document.createElement('div');
  const root = createRoot(container);
  const opened: string[] = [];
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const previousRequire = Object.getOwnPropertyDescriptor(globalThis, 'require');

  try {
    Object.defineProperty(globalThis, 'require', {
      configurable: true,
      value: (specifier: string) => {
        if (specifier !== 'electron') {
          throw new Error(`Unexpected test module request: ${specifier}`);
        }
        return {
          shell: {
            openExternal: (url: string) => {
              opened.push(url);
            }
          }
        };
      }
    });

    const props: NotificationsProps = {
      updateShowing: true,
      updateVersion: '4.0.0',
      updateNote: null,
      updateReleaseUrl: 'https://example.org/download',
      updateCanInstall: false,
      onDismissFont: () => {},
      onDismissResize: () => {},
      onDismissUpdate: () => {},
      onDismissMessage: () => {},
      onUpdateInstall: () => {}
    };
    await act(async () => {
      root.render(createElement(Notifications, props));
    });

    const links = [...container.querySelectorAll('a')];
    const updateLink = links.find((link) => link.textContent.trim() === 'notes');
    const downloadLink = links.find((link) => link.textContent.trim() === 'Download');
    if (!updateLink || !downloadLink) {
      throw new Error('Expected update notes and download links to render');
    }

    await act(async () => {
      updateLink.href = 'https://example.org/notes';
      updateLink.click();
      updateLink.href = 'ssh://example.org/notes';
      updateLink.click();

      downloadLink.href = 'https://example.org/download';
      downloadLink.click();
      downloadLink.href = 'file:///private/package';
      downloadLink.click();
    });

    expect(opened).toEqual(['https://example.org/notes', 'https://example.org/download']);
    expect(warn.mock.calls).toEqual([
      ['[notification]', {category: 'invalid-web-link'}],
      ['[notification]', {category: 'invalid-web-link'}]
    ]);
  } finally {
    warn.mockRestore();
    if (previousRequire) {
      Object.defineProperty(globalThis, 'require', previousRequire);
    } else {
      Reflect.deleteProperty(globalThis, 'require');
    }
    await act(async () => {
      root.unmount();
    });
    cleanup();
  }
});
